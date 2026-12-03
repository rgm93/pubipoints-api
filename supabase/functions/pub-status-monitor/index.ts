import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

serve(async req => {
  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  );

  const url = new URL(req.url);
  console.log(`🔍 Notification Processor Monitor request: ${req.method} ${url.pathname}`);

  try {
    // Check for unprocessed notifications
    const { data: notifications, error: notificationError } = await supabase
      .from('websocket_notifications')
      .select('*')
      .eq('processed', false)
      .order('created_at', { ascending: true });

    if (notificationError) {
      throw new Error(`Error fetching notifications: ${notificationError.message}`);
    }

    if (!notifications || notifications.length === 0) {
      console.log('✅ No unprocessed notifications found');
      return new Response(
        JSON.stringify({
          success: true,
          message: 'No unprocessed notifications found',
          processed_count: 0,
          timestamp: new Date().toISOString(),
        }),
        {
          headers: { 'Content-Type': 'application/json' },
          status: 200,
        },
      );
    }

    console.log(`📨 Processing ${notifications.length} notifications`);

    // Get all schedules and exceptions once
    const { data: schedules, error: schedulesError } = await supabase
      .from('pub_schedules')
      .select('*');

    const { data: exceptions, error: exceptionsError } = await supabase
      .from('pub_schedule_exceptions')
      .select('*');

    if (schedulesError || exceptionsError) {
      throw new Error('Error fetching schedules/exceptions');
    }

    // Get current time in Madrid
    const now = new Date();
    const utcHour = now.getUTCHours();
    const utcMinutes = now.getUTCMinutes();

    // Madrid is UTC+1 in winter, UTC+2 in summer
    // For simplicity, we'll use UTC+1 (can be adjusted for DST)
    const madridHour = (utcHour + 1) % 24;
    const madridMinutes = madridHour * 60 + utcMinutes;

    // Build date string manually
    const year = now.getUTCFullYear();
    const month = String(now.getUTCMonth() + 1).padStart(2, '0');
    const day = String(now.getUTCDate()).padStart(2, '0');
    const todayStr = `${year}-${month}-${day}`;
    const dayOfWeek = now.getUTCDay(); // 0=Sunday, 1=Monday, ..., 6=Saturday

    console.log(`🕐 Current Madrid time: ${madridHour}:${utcMinutes.toString().padStart(2, '0')}`);
    console.log(`📅 Today: ${todayStr}, Day of week: ${dayOfWeek}`);

    // Get unique pub IDs from notifications
    const pubIds = [...new Set(notifications.map(n => n.pub_id))];
    console.log(`🎯 Processing pubs: ${pubIds.join(', ')}`);

    // Get current pub statuses
    const { data: currentPubs, error: pubsError } = await supabase
      .from('pubs')
      .select('id, is_opened')
      .in('id', pubIds);

    if (pubsError) {
      throw new Error(`Error fetching current pubs: ${pubsError.message}`);
    }

    const currentStatusMap = new Map(currentPubs?.map(pub => [pub.id, pub.is_opened]) || []);

    // Calculate new status for each pub
    const updatedPubs = [];
    const processedNotifications = [];

    for (const pubId of pubIds) {
      // Check for exceptions first
      const todayException = exceptions?.find(
        exc => exc.exception_date === todayStr && exc.pub_id === pubId,
      );

      let isOpen = false;
      let reason = '';

      if (todayException) {
        isOpen = todayException.is_open;
        reason = `Exception: ${isOpen ? 'Open' : 'Closed'}`;
        console.log(`📋 Pub ${pubId}: Exception found - ${isOpen ? '🟢' : '🔴'} (${reason})`);
      } else {
        // Find schedule for today
        const baseSchedule = schedules?.find(schedule => {
          const scheduleDay = parseInt(schedule.day_of_week);
          return scheduleDay === dayOfWeek && schedule.pub_id === pubId;
        });

        if (baseSchedule) {
          // Parse times safely
          const openTime = baseSchedule.open_time;
          const closeTime = baseSchedule.close_time;

          if (openTime && closeTime && openTime.length >= 5 && closeTime.length >= 5) {
            const openHour = parseInt(openTime.substring(0, 2));
            const openMin = parseInt(openTime.substring(3, 5));
            const closeHour = parseInt(closeTime.substring(0, 2));
            const closeMin = parseInt(closeTime.substring(3, 5));

            const openMinutes = openHour * 60 + openMin;
            const closeMinutes = closeHour * 60 + closeMin;

            // Handle overnight schedules (e.g., 15:00 to 04:00)
            if (closeMinutes < openMinutes) {
              // Overnight schedule: open if current time >= open OR current time < close
              isOpen = madridMinutes >= openMinutes || madridMinutes < closeMinutes;
            } else {
              // Normal schedule: open if current time is between open and close
              isOpen = madridMinutes >= openMinutes && madridMinutes < closeMinutes;
            }

            reason = `Schedule ${openTime}-${closeTime}`;
            console.log(
              `📋 Pub ${pubId}: ${reason} - ${isOpen ? '🟢' : '🔴'} (Madrid: ${madridMinutes}min, Open: ${openMinutes}min, Close: ${closeMinutes}min)`,
            );
          } else {
            isOpen = false;
            reason = 'Invalid schedule format';
            console.log(`📋 Pub ${pubId}: Invalid schedule format - 🔴`);
          }
        } else {
          isOpen = false;
          reason = 'No schedule';
          console.log(`📋 Pub ${pubId}: No schedule found - 🔴`);
        }
      }

      const currentStatus = currentStatusMap.get(pubId);

      // Only update if status changed
      if (currentStatus !== isOpen) {
        updatedPubs.push({
          id: pubId,
          is_opened: isOpen,
          updated_at: now.toISOString(),
        });
        console.log(
          `🔄 Pub ${pubId}: ${currentStatus ? '🟢' : '🔴'} → ${isOpen ? '🟢' : '🔴'} (${reason})`,
        );
      } else {
        console.log(`✅ Pub ${pubId}: No change - ${isOpen ? '🟢' : '🔴'} (${reason})`);
      }

      // Mark notifications for this pub as processed
      const pubNotifications = notifications.filter(n => n.pub_id === pubId);
      processedNotifications.push(...pubNotifications.map(n => n.id));
    }

    // Update pubs with new status
    if (updatedPubs.length > 0) {
      // Update each pub individually to avoid constraint issues
      for (const pubUpdate of updatedPubs) {
        const { error: updateError } = await supabase
          .from('pubs')
          .update({ is_opened: pubUpdate.is_opened, updated_at: pubUpdate.updated_at })
          .eq('id', pubUpdate.id);

        if (updateError) {
          console.error(`❌ Error updating pub ${pubUpdate.id}: ${updateError.message}`);
          throw new Error(`Error updating pub ${pubUpdate.id}: ${updateError.message}`);
        }
      }

      console.log(`✅ Updated ${updatedPubs.length} pubs with new status`);
    }

    // Mark notifications as processed
    if (processedNotifications.length > 0) {
      const { error: markProcessedError } = await supabase
        .from('websocket_notifications')
        .update({ processed: true })
        .in('id', processedNotifications);

      if (markProcessedError) {
        console.error(`❌ Error marking notifications as processed: ${markProcessedError.message}`);
        throw new Error(`Error marking notifications as processed: ${markProcessedError.message}`);
      }

      console.log(`✅ Marked ${processedNotifications.length} notifications as processed`);
    }

    return new Response(
      JSON.stringify({
        success: true,
        message: `Processed ${notifications.length} notifications, updated ${updatedPubs.length} pubs`,
        processed_notifications: processedNotifications.length,
        updated_pubs: updatedPubs.length,
        madrid_time: `${madridHour}:${utcMinutes.toString().padStart(2, '0')}`,
        timestamp: now.toISOString(),
      }),
      {
        headers: { 'Content-Type': 'application/json' },
        status: 200,
      },
    );
  } catch (error) {
    console.error('❌ Error in notification processor monitor:', error);
    return new Response(
      JSON.stringify({
        success: false,
        error: error.message,
      }),
      {
        headers: { 'Content-Type': 'application/json' },
        status: 500,
      },
    );
  }
});
