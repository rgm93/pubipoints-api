import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

// This function runs every 5 minutes via Supabase cron
serve(async req => {
  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  );

  console.log(`🕐 5-Minute Scheduler running at: ${new Date().toISOString()}`);

  try {
    // Get all pubs and calculate current status
    const { data: pubs, error: pubsError } = await supabase
      .from('pubs')
      .select('id, name, is_opened');

    if (pubsError) {
      throw new Error(`Error fetching pubs: ${pubsError.message}`);
    }

    // Get schedules and exceptions
    const { data: schedules, error: schedulesError } = await supabase
      .from('pub_schedules')
      .select('*');

    const { data: exceptions, error: exceptionsError } = await supabase
      .from('pub_schedule_exceptions')
      .select('*');

    if (schedulesError || exceptionsError) {
      throw new Error('Error fetching schedules/exceptions');
    }

    console.log(`📊 Processing ${pubs?.length} pubs for time-based updates`);

    // Get current time in Madrid
    const now = new Date();
    const utcHour = now.getUTCHours();
    const utcMinutes = now.getUTCMinutes();

    // Madrid is UTC+1 in winter, UTC+2 in summer
    const madridHour = (utcHour + 1) % 24;
    const madridMinutes = madridHour * 60 + utcMinutes;

    // Build date string manually
    const year = now.getUTCFullYear();
    const month = String(now.getUTCMonth() + 1).padStart(2, '0');
    const day = String(now.getUTCDate()).padStart(2, '0');
    const todayStr = `${year}-${month}-${day}`;
    const dayOfWeek = now.getUTCDay();

    console.log(`🕐 Current Madrid time: ${madridHour}:${utcMinutes.toString().padStart(2, '0')}`);

    // Calculate status for each pub
    const updatedPubs = [];
    for (const pub of pubs || []) {
      // Check for exceptions first
      const todayException = exceptions?.find(
        exc => exc.exception_date === todayStr && exc.pub_id === pub.id,
      );

      let isOpen = false;
      let reason = '';

      if (todayException) {
        isOpen = todayException.is_open;
        reason = `Exception: ${isOpen ? 'Open' : 'Closed'}`;
      } else {
        // Find schedule for today
        const baseSchedule = schedules?.find(schedule => {
          const scheduleDay = parseInt(schedule.day_of_week);
          return scheduleDay === dayOfWeek && schedule.pub_id === pub.id;
        });

        if (baseSchedule) {
          const openTime = baseSchedule.open_time;
          const closeTime = baseSchedule.close_time;

          if (openTime && closeTime && openTime.length >= 5 && closeTime.length >= 5) {
            const openHour = parseInt(openTime.substring(0, 2));
            const openMin = parseInt(openTime.substring(3, 5));
            const closeHour = parseInt(closeTime.substring(0, 2));
            const closeMin = parseInt(closeTime.substring(3, 5));

            const openMinutes = openHour * 60 + openMin;
            const closeMinutes = closeHour * 60 + closeMin;

            // Handle overnight schedules
            if (closeMinutes < openMinutes) {
              isOpen = madridMinutes >= openMinutes || madridMinutes < closeMinutes;
            } else {
              isOpen = madridMinutes >= openMinutes && madridMinutes < closeMinutes;
            }

            reason = `Schedule ${openTime}-${closeTime}`;
          } else {
            isOpen = false;
            reason = 'Invalid schedule';
          }
        } else {
          isOpen = false;
          reason = 'No schedule';
        }
      }

      // Only update if status changed
      if (pub.is_opened !== isOpen) {
        updatedPubs.push({
          id: pub.id,
          is_opened: isOpen,
          updated_at: now.toISOString(),
        });
        console.log(
          `🔄 ${pub.name}: ${pub.is_opened ? '🟢' : '🔴'} → ${isOpen ? '🟢' : '🔴'} (${reason})`,
        );
      }
    }

    // Update pubs with new status
    if (updatedPubs.length > 0) {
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

      console.log(`✅ Updated ${updatedPubs.length} pubs based on time schedules`);
    } else {
      console.log(`✅ No time-based status changes needed`);
    }

    // Also process any pending notifications
    const { data: notifications, error: notificationError } = await supabase
      .from('websocket_notifications')
      .select('*')
      .eq('processed', false)
      .limit(50);

    if (!notificationError && notifications && notifications.length > 0) {
      console.log(`📨 Also processing ${notifications.length} pending notifications`);

      // Call the notification processor
      const monitorUrl = `${Deno.env.get('SUPABASE_URL')}/functions/v1/pub-status-monitor/check`;
      const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

      try {
        const response = await fetch(monitorUrl, {
          method: 'GET',
          headers: {
            'Authorization': `Bearer ${serviceRoleKey}`,
            'Content-Type': 'application/json',
          },
        });

        if (response.ok) {
          const result = await response.json();
          console.log(`✅ Processed notifications:`, result);
        }
      } catch (error) {
        console.error(`❌ Error processing notifications:`, error);
      }
    }

    return new Response(
      JSON.stringify({
        success: true,
        message: `5-minute scheduler completed`,
        time_based_updates: updatedPubs.length,
        madrid_time: `${madridHour}:${utcMinutes.toString().padStart(2, '0')}`,
        timestamp: now.toISOString(),
      }),
      {
        headers: { 'Content-Type': 'application/json' },
        status: 200,
      },
    );
  } catch (error) {
    console.error('❌ 5-Minute Scheduler error:', error);
    return new Response(
      JSON.stringify({
        success: false,
        error: error.message,
        timestamp: new Date().toISOString(),
      }),
      {
        headers: { 'Content-Type': 'application/json' },
        status: 500,
      },
    );
  }
});
