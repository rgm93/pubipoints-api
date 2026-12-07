import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type, x-pubify-secret',
};

const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';
const EXPO_RECEIPTS_URL = 'https://exp.host/--/api/v2/push/getReceipts';

// Marketing/retention channels — subject to Europe/Madrid quiet hours and
// per-user frequency caps. Transactional events (points earned, raffle win,
// new promo) always go through immediately.
const MARKETING_TYPES = new Set([
  'reengagement',
  'points_reminder',
  'points_gap',
  'pub_opening_soon',
  'pub_now_open',
  'promo_ending',
  'new_user_discovery',
  'birthday',
]);
const MAX_MARKETING_PER_DAY = 1;
const MAX_MARKETING_PER_WEEK = 3;
const QUIET_START_HOUR = 10; // inclusive, Europe/Madrid
const QUIET_END_HOUR = 22; // exclusive

// push channel → notifications.type (info | warning | error | success)
const NOTIF_TYPE: Record<string, string> = {
  transaction_validated: 'success',
  raffle_winner: 'success',
  birthday: 'success',
  points_gap: 'info',
  points_reminder: 'info',
  pub_now_open: 'info',
  pub_opening_soon: 'info',
  promo_ending: 'warning',
  promotion_created: 'info',
  event_created: 'info',
  new_user_discovery: 'info',
  reengagement: 'info',
};

type Target = {
  user_id: string;
  type: string; // channel name, stored in push_log.type
  title: string;
  body: string;
  pub_id?: string | null;
  data?: Record<string, unknown>;
  dedupeKey?: string; // never send twice the same key to the same user
};

function json(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

// Europe/Madrid wall-clock parts. Pubs write schedules in local time.
function madridParts(now = new Date()) {
  const d = new Date(now.toLocaleString('en-US', { timeZone: 'Europe/Madrid' }));
  return {
    dow: d.getDay(), // 0=Sunday … 6=Saturday (matches pub_schedules.day_of_week)
    hour: d.getHours(),
    minutes: d.getHours() * 60 + d.getMinutes(),
    dayStamp: d.toISOString().slice(0, 10),
  };
}

function hhmmToMinutes(t: string | null): number | null {
  if (!t || t.length < 5) return null;
  const h = parseInt(t.slice(0, 2), 10);
  const m = parseInt(t.slice(3, 5), 10);
  return Number.isNaN(h) || Number.isNaN(m) ? null : h * 60 + m;
}

function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

// Only internal callers may trigger pushes: DB triggers and pg_cron sign the
// request with a secret stored in push_config, readable only by service role.
serve(async req => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const admin = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
    );

    const { data: config } = await admin.from('push_config').select('key, value');
    const expected = config?.find(c => c.key === 'internal_secret')?.value;
    if (!expected || req.headers.get('x-pubify-secret') !== expected) {
      return json({ error: 'Unauthorized' }, 401);
    }

    const { type, record } = await req.json();

    if (type === 'cleanup_tokens') {
      return json(await cleanupTokens(admin));
    }

    const targets: Target[] =
      type === 'engine_tick'
        ? await engineTick(admin)
        : (await buildTargets(admin, type, record ?? {})).map(t => ({ ...t, type }));

    if (!targets.length) return json({ sent: 0 });

    let filtered = await applyDedupe(admin, targets);
    const isMarketing = type === 'engine_tick' || MARKETING_TYPES.has(type);
    if (isMarketing) {
      const { hour } = madridParts();
      if (hour < QUIET_START_HOUR || hour >= QUIET_END_HOUR) {
        return json({ sent: 0, skipped: 'quiet_hours' });
      }
      filtered = await applyFrequencyCap(admin, filtered);
      if (!filtered.length) return json({ sent: 0, skipped: 'capped' });
    }

    const userIds = [...new Set(filtered.map(t => t.user_id))];
    const tokensByUser = await tokensFor(admin, userIds);
    const messages: any[] = [];
    const logRows: any[] = [];
    for (const t of filtered) {
      for (const token of tokensByUser.get(t.user_id) ?? []) {
        messages.push({
          to: token,
          title: t.title,
          body: t.body,
          sound: 'default',
          data: { ...t.data, pubId: t.pub_id ?? null, pushType: t.type },
        });
        logRows.push({
          user_id: t.user_id,
          type: t.type,
          pub_id: t.pub_id ?? null,
          title: t.title,
          body: t.body,
          expo_push_token: token,
          metadata: t.dedupeKey ? { dedupe: t.dedupeKey } : {},
        });
      }
    }
    if (!messages.length) return json({ sent: 0, skipped: 'no_tokens' });

    const EXPO_BATCH_SIZE = 100;
    const sentLogRows: any[] = [];
    const allTickets: any[] = [];
    const deadTokens = new Set<string>();

    for (let offset = 0; offset < messages.length; offset += EXPO_BATCH_SIZE) {
      const batchMessages = messages.slice(offset, offset + EXPO_BATCH_SIZE);
      const batchLogRows = logRows.slice(offset, offset + EXPO_BATCH_SIZE);

      let res: Response;
      let tickets: any;
      try {
        res = await fetch(EXPO_PUSH_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(batchMessages),
        });
        tickets = await res.json();
      } catch (batchErr) {
        console.error('Expo push batch error:', batchErr);
        continue;
      }
      if (!res.ok) {
        console.error('Expo push error:', tickets);
        continue;
      }

      const ticketList = tickets?.data ?? [];
      allTickets.push(...ticketList);
      batchLogRows.forEach((row, i) => {
        const ticket = ticketList[i];
        row.expo_ticket_id = ticket?.id ?? null;
        if (ticket?.status === 'error' && ticket?.details?.error === 'DeviceNotRegistered') {
          deadTokens.add(row.expo_push_token);
        }
      });
      sentLogRows.push(...batchLogRows);
    }

    if (deadTokens.size) {
      await admin.from('push_tokens').delete().in('expo_push_token', [...deadTokens]);
    }

    if (sentLogRows.length) {
      await admin.from('push_log').insert(sentLogRows);

      // Mirror into `notifications` — one entry per user/message in the shared
      // in-app feed (not one per device token).
      const seenNotifs = new Set<string>();
      const notifRows: any[] = [];
      for (const r of sentLogRows) {
        const key = `${r.user_id}:${r.type}:${r.pub_id ?? ''}:${r.title}:${r.body}`;
        if (seenNotifs.has(key)) continue;
        seenNotifs.add(key);
        notifRows.push({
          user_id: r.user_id,
          type: NOTIF_TYPE[r.type] ?? 'info',
          title: r.title,
          message: r.body,
          metadata: { pub_id: r.pub_id, kind: 'push', push_type: r.type },
        });
      }
      if (notifRows.length) {
        await admin.from('notifications').insert(notifRows);
      }

      const remindedUsers = [
        ...new Set(sentLogRows.filter(r => r.type === 'points_reminder').map(r => r.user_id)),
      ];
      if (remindedUsers.length) {
        await admin
          .from('profiles')
          .update({ points_reminder_notified_at: new Date().toISOString() })
          .in('id', remindedUsers);
      }
    }

    return json({ sent: sentLogRows.length, tickets: { data: allTickets } });
  } catch (error) {
    console.error('send-push error:', error);
    return json({ error: error.message }, 400);
  }
});

// ---------------------------------------------------------------------------
// Frequency cap: at most MAX_MARKETING_PER_DAY marketing push per 24h and
// MAX_MARKETING_PER_WEEK per 7d per user (measured on push_log).
async function applyFrequencyCap(admin: any, targets: Target[]): Promise<Target[]> {
  const ids = [...new Set(targets.map(t => t.user_id))];
  const weekAgo = new Date(Date.now() - 7 * 86400e3).toISOString();
  const { data } = await admin
    .from('push_log')
    .select('user_id, sent_at, type, title, body')
    .in('user_id', ids)
    .in('type', [...MARKETING_TYPES])
    .gt('sent_at', weekAgo);
  // Count distinct pushes per user (not one per device token).
  const timesByUser = new Map<string, number[]>();
  const seenSend = new Set<string>();
  for (const row of data ?? []) {
    const sendKey = `${row.user_id}:${row.sent_at}:${row.type}:${row.title}:${row.body}`;
    if (seenSend.has(sendKey)) continue;
    seenSend.add(sendKey);
    const list = timesByUser.get(row.user_id) ?? [];
    list.push(new Date(row.sent_at).getTime());
    timesByUser.set(row.user_id, list);
  }
  const now = Date.now();
  const accepted: Target[] = [];
  for (const t of targets) {
    const times = timesByUser.get(t.user_id) ?? [];
    const sentToday = times.filter(ts => now - ts < 24 * 3600e3).length;
    if (sentToday >= MAX_MARKETING_PER_DAY || times.length >= MAX_MARKETING_PER_WEEK) continue;
    times.push(now);
    timesByUser.set(t.user_id, times);
    accepted.push(t);
  }
  return accepted;
}

// Never send the same dedupeKey twice to the same user (checked on push_log).
async function applyDedupe(admin: any, targets: Target[]): Promise<Target[]> {
  const keyed = targets.filter(t => t.dedupeKey);
  if (!keyed.length) return targets;
  const ids = [...new Set(keyed.map(t => t.user_id))];
  const { data } = await admin
    .from('push_log')
    .select('user_id, metadata')
    .in('user_id', ids)
    .not('metadata->>dedupe', 'is', null);
  const seen = new Set((data ?? []).map((r: any) => `${r.user_id}:${r.metadata?.dedupe}`));
  return targets.filter(t => !t.dedupeKey || !seen.has(`${t.user_id}:${t.dedupeKey}`));
}

// ---------------------------------------------------------------------------
// engine_tick — hourly dispatcher. Each channel decides internally whether
// it's its turn based on Europe/Madrid time.
async function engineTick(admin: any): Promise<Target[]> {
  const m = madridParts();
  const out: Target[] = [];
  out.push(...(await channelOpeningSoon(admin, m)));
  out.push(...(await channelPromoEnding(admin)));
  // Points-gap nudges on Tue/Thu/Sat early evening — varied weekdays, before
  // the usual going-out hours, when a nudge can still change tonight's plan.
  if ([2, 4, 6].includes(m.dow) && m.hour >= 17 && m.hour <= 19) {
    out.push(...(await channelPointsGap(admin)));
  }
  // New-user discovery in the early afternoon.
  if (m.hour >= 12 && m.hour <= 14) {
    out.push(...(await channelNewUserDiscovery(admin)));
  }
  // Birthday greetings late morning — only for users who filled birth_date
  // (OAuth signups often never provide it).
  if (m.hour >= 10 && m.hour <= 14) {
    out.push(...(await channelBirthday(admin, m)));
  }
  // In-app only — writes to the shared notifications feed, never pushes.
  await channelRewardAvailableInApp(admin);
  await channelBirthdayMissingInApp(admin);
  // Birthday gifts: grants today's rewards (idempotent), expires stale ones
  // and queues the 3-day reminder — all inside the RPC.
  await admin.rpc('grant_birthday_gifts').then(({ error }) => {
    if (error) console.warn('grant_birthday_gifts error:', error);
  });
  return out;
}

// Monthly nudge (in-app only) for users who never set birth_date — without
// it the birthday channel can't fire for them.
async function channelBirthdayMissingInApp(admin: any) {
  const { data: profs } = await admin
    .from('profiles')
    .select('id, role')
    .is('birth_date', null)
    .limit(500);
  if (!profs?.length) return;

  // Clients only — staff roles get no birthday nudges.
  const clients = profs.filter((p: any) => (p.role ?? 'user') === 'user');
  if (!clients.length) return;

  const period = new Date().toISOString().slice(0, 7); // one nudge per month
  const userIds = clients.map((p: any) => p.id);
  const { data: existing } = await admin
    .from('notifications')
    .select('user_id, metadata')
    .in('user_id', userIds)
    .eq('metadata->>kind', 'birthday_missing');
  const seen = new Set(
    (existing ?? [])
      .filter((r: any) => r.metadata?.dedupe === `bday_missing:${period}`)
      .map((r: any) => r.user_id),
  );
  const rows = clients
    .filter((p: any) => !seen.has(p.id))
    .map((p: any) => ({
      user_id: p.id,
      type: 'info',
      title: '¿Cuándo es tu cumpleaños?',
      message:
        'Añade tu fecha de nacimiento en Ajustes > Editar perfil — el día de tu cumpleaños te espera una consumición gratis en el pub que elijas 🎁',
      metadata: { kind: 'birthday_missing', dedupe: `bday_missing:${period}` },
    }));
  if (rows.length) await admin.from('notifications').insert(rows);
}

// "Free drink available!" in-app notification when a balance crosses the
// cheapest reward at a pub. Re-fires at most once per pub per 14 days.
async function channelRewardAvailableInApp(admin: any) {
  const { data: balances } = await admin
    .from('user_pub_points')
    .select('user_id, pub_id, points')
    .gt('points', 0);
  if (!balances?.length) return;

  const pubIds = [...new Set(balances.map((b: any) => b.pub_id))];
  const { data: pubs } = await admin
    .from('pubs')
    .select('id, name')
    .in('id', pubIds)
    .eq('is_active', true);
  const pubNameById = new Map((pubs ?? []).map((p: any) => [p.id, p.name]));
  const productsByPub = await productsForPubs(admin, pubIds);

  const rows: any[] = [];
  for (const b of balances) {
    if (!pubNameById.has(b.pub_id)) continue;
    const prods = productsByPub.get(b.pub_id) ?? [];
    const affordable = [...prods].reverse().find((p: any) => p.points_cost <= b.points);
    if (!affordable) continue;
    rows.push({
      user_id: b.user_id,
      type: 'success',
      title: '¡Tienes una consumición gratis!',
      message: `Ya puedes canjear ${affordable.name} en ${pubNameById.get(b.pub_id)} por ${affordable.points_cost} puntos`,
      metadata: {
        pub_id: b.pub_id,
        kind: 'reward_available',
      },
    });
  }
  if (!rows.length) return;

  const userIds = [...new Set(rows.map(r => r.user_id))];
  const twoWeeksAgo = new Date(Date.now() - 14 * 86400e3).toISOString();
  const { data: existing } = await admin
    .from('notifications')
    .select('user_id, metadata')
    .in('user_id', userIds)
    .eq('metadata->>kind', 'reward_available')
    .gt('created_at', twoWeeksAgo);
  const seen = new Set((existing ?? []).map((r: any) => `${r.user_id}:${r.metadata?.pub_id}`));
  const fresh = rows.filter(r => !seen.has(`${r.user_id}:${r.metadata.pub_id}`));
  if (fresh.length) await admin.from('notifications').insert(fresh);
}

// Users whose birth_date matches today's month/day (Europe/Madrid).
async function channelBirthday(admin: any, m: { dayStamp: string }): Promise<Target[]> {
  const [mm, dd] = m.dayStamp.slice(5).split('-');
  const { data: profs } = await admin
    .from('profiles')
    .select('id, display_name, role, birth_date')
    .not('birth_date', 'is', null);
  const todays = (profs ?? []).filter((p: any) => {
    if ((p.role ?? 'user') !== 'user') return false;
    const b = String(p.birth_date ?? '');
    return b.slice(5, 7) === mm && b.slice(8, 10) === dd;
  });
  if (!todays.length) return [];

  // Users who were granted the free-drink gift today get the richer copy.
  const { data: rewards } = await admin
    .from('birthday_rewards')
    .select('user_id')
    .in(
      'user_id',
      todays.map((p: any) => p.id),
    )
    .eq('status', 'available');
  const gifted = new Set((rewards ?? []).map((r: any) => r.user_id));

  return todays.map((p: any) => ({
    user_id: p.id,
    type: 'birthday',
    title: '¡Feliz cumpleaños!',
    body: gifted.has(p.id)
      ? `${p.display_name ? `${p.display_name}, h` : 'H'}oy es tu día — tienes una consumición de regalo esperándote en el pub que elijas 🎁`
      : `${p.display_name ? `${p.display_name}, h` : 'H'}oy es tu día — brinda con tus puntos en tu pub favorito`,
    data: {},
    dedupeKey: `bday:${m.dayStamp.slice(0, 4)}`,
  }));
}

// Pubs opening within the next ~2h → nudge engaged users (favorites, point
// holders, recent visitors) so the pub is top-of-mind before it opens.
async function channelOpeningSoon(
  admin: any,
  m: { dow: number; minutes: number; dayStamp: string },
) {
  const { data: scheds } = await admin
    .from('pub_schedules')
    .select('pub_id, open_time')
    .eq('day_of_week', m.dow)
    .eq('is_open', true);
  const opening = (scheds ?? []).filter((s: any) => {
    const om = hhmmToMinutes(s.open_time);
    if (om === null) return false;
    const diff = om - m.minutes;
    return diff >= 45 && diff <= 125;
  });
  if (!opening.length) return [];

  const pubIds = [...new Set(opening.map((s: any) => s.pub_id))];
  const { data: pubs } = await admin
    .from('pubs')
    .select('id, name')
    .in('id', pubIds)
    .eq('is_active', true);

  const targets: Target[] = [];
  for (const pub of pubs ?? []) {
    for (const uid of await engagedUserIds(admin, pub.id)) {
      const reward = await rewardContext(admin, uid, pub.id);
      targets.push({
        user_id: uid,
        type: 'pub_opening_soon',
        pub_id: pub.id,
        title: `${pub.name} abre en breve`,
        body: reward?.next
          ? `Te faltan ${reward.next.points_cost - reward.points} puntos para ${reward.next.name} — el pub abre en menos de dos horas`
          : reward?.affordable
            ? `¡Ya puedes canjear ${reward.affordable.name}! El pub abre en menos de dos horas`
            : 'Abre en menos de dos horas — suma puntos con tu próxima consumición',
        data: { pubId: pub.id },
        dedupeKey: `opening:${pub.id}:${m.dayStamp}`,
      });
    }
  }
  return targets;
}

// Tue/Thu/Sat early evening: "you're X points from a free drink" per user's
// highest-balance pub.
async function channelPointsGap(admin: any): Promise<Target[]> {
  const [{ data: balances }, { data: activePubs }] = await Promise.all([
    admin.from('user_pub_points').select('user_id, pub_id, points').gt('points', 0),
    admin.from('pubs').select('id, name').eq('is_active', true),
  ]);
  const pubNameById = new Map((activePubs ?? []).map((p: any) => [p.id, p.name]));

  const bestByUser = new Map<string, { pub_id: string; points: number }>();
  for (const row of balances ?? []) {
    if (!pubNameById.has(row.pub_id)) continue;
    const cur = bestByUser.get(row.user_id);
    if (!cur || row.points > cur.points) bestByUser.set(row.user_id, row);
  }
  if (!bestByUser.size) return [];

  const pubIds = [...new Set([...bestByUser.values()].map(v => v.pub_id))];
  const productsByPub = await productsForPubs(admin, pubIds);

  const weekStamp = madridParts().dayStamp.slice(0, 7) + '-w' + isoWeek(new Date());
  return [...bestByUser.entries()].map(([userId, entry]) => {
    const pubName = pubNameById.get(entry.pub_id) ?? 'tu pub';
    const prods = productsByPub.get(entry.pub_id) ?? [];
    const next = prods.find(p => p.points_cost > entry.points);
    const affordable = [...prods].reverse().find(p => p.points_cost <= entry.points);
    return {
      user_id: userId,
      type: 'points_gap',
      pub_id: entry.pub_id,
      title: next ? 'Te queda poco para tu premio' : 'Tus puntos te esperan',
      body: next
        ? `Te faltan ${next.points_cost - entry.points} puntos para ${next.name} en ${pubName}`
        : affordable
          ? `¡Ya puedes canjear ${affordable.name} en ${pubName}!`
          : `Tienes ${entry.points} puntos esperándote en ${pubName}`,
      data: { pubId: entry.pub_id },
      dedupeKey: `gap:${entry.pub_id}:${weekStamp}`,
    };
  });
}

// Promotions expiring within 48h → warn engaged users once per promo.
async function channelPromoEnding(admin: any): Promise<Target[]> {
  const now = Date.now();
  const { data: promos } = await admin
    .from('promotions')
    .select('id, name, valid_until, pub_id')
    .eq('is_active', true)
    .not('valid_until', 'is', null)
    .gt('valid_until', new Date(now).toISOString())
    .lt('valid_until', new Date(now + 48 * 3600e3).toISOString());
  if (!promos?.length) return [];

  const targets: Target[] = [];
  for (const promo of promos) {
    const pubName = promo.pub_id ? await getPubName(admin, promo.pub_id) : null;
    for (const uid of await engagedUserIds(admin, promo.pub_id)) {
      targets.push({
        user_id: uid,
        type: 'promo_ending',
        pub_id: promo.pub_id,
        title: 'Tu promoción termina pronto',
        body: `${promo.name} en ${pubName ?? 'tu pub'} caduca en menos de 48h`,
        data: { pubId: promo.pub_id },
        dedupeKey: `promo:${promo.id}`,
      });
    }
  }
  return targets;
}

// Users with a known location but zero engagement (never visited, no points,
// no favorites) → suggest their nearest active pub.
async function channelNewUserDiscovery(admin: any): Promise<Target[]> {
  const { data: profs } = await admin
    .from('profiles')
    .select('id, last_latitude, last_longitude')
    .not('last_latitude', 'is', null)
    .not('last_longitude', 'is', null);
  if (!profs?.length) return [];

  const ids = profs.map((p: any) => p.id);
  const [{ data: tx }, { data: pts }, { data: favs }, { data: pushes }] = await Promise.all([
    admin.from('pub_transactions').select('user_id').in('user_id', ids),
    admin.from('user_pub_points').select('user_id').in('user_id', ids),
    admin.from('user_favorites').select('user_id').in('user_id', ids),
    admin
      .from('push_log')
      .select('user_id')
      .eq('type', 'new_user_discovery')
      .in('user_id', ids)
      .gt('sent_at', new Date(Date.now() - 7 * 86400e3).toISOString()),
  ]);
  const engaged = new Set(
    [...(tx ?? []), ...(pts ?? []), ...(favs ?? [])].map((r: any) => r.user_id),
  );
  const recentlyNudged = new Set((pushes ?? []).map((r: any) => r.user_id));

  const { data: pubs } = await admin
    .from('pubs')
    .select('id, name, latitude, longitude')
    .eq('is_active', true)
    .not('latitude', 'is', null)
    .not('longitude', 'is', null);
  if (!pubs?.length) return [];

  const targets: Target[] = [];
  for (const prof of profs) {
    if (engaged.has(prof.id) || recentlyNudged.has(prof.id)) continue;
    let best: any = null;
    let bestKm = Infinity;
    for (const pub of pubs) {
      const km = haversineKm(prof.last_latitude, prof.last_longitude, pub.latitude, pub.longitude);
      if (km < bestKm) {
        bestKm = km;
        best = pub;
      }
    }
    if (!best || bestKm > 25) continue;
    targets.push({
      user_id: prof.id,
      type: 'new_user_discovery',
      pub_id: best.id,
      title: `Descubre ${best.name}`,
      body: `Está a ${bestKm < 1 ? 'menos de 1' : Math.round(bestKm)} km de ti — suma puntos con tu primera consumición`,
      data: { pubId: best.id },
      dedupeKey: `discover:${best.id}`,
    });
  }
  return targets;
}

// ---------------------------------------------------------------------------
// Expo receipts cleanup: find dead devices (reinstalls, revokes) and delete
// their tokens so pushes stop targeting them.
async function cleanupTokens(admin: any) {
  const since = new Date(Date.now() - 14 * 86400e3).toISOString();
  const { data: rows } = await admin
    .from('push_log')
    .select('expo_ticket_id, expo_push_token')
    .not('expo_ticket_id', 'is', null)
    .gt('sent_at', since)
    .limit(1000);
  const ids = [...new Set((rows ?? []).map((r: any) => r.expo_ticket_id))];
  if (!ids.length) return { checked: 0, removed: 0 };

  const receiptsRes = await fetch(EXPO_RECEIPTS_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids }),
  });
  const receipts = await receiptsRes.json();
  const deadTickets = new Set(
    Object.entries(receipts?.data ?? {})
      .filter(([, r]: any) => r.status === 'error' && r.details?.error === 'DeviceNotRegistered')
      .map(([id]) => id),
  );
  const deadTokens = [
    ...new Set(
      (rows ?? [])
        .filter((r: any) => deadTickets.has(r.expo_ticket_id))
        .map((r: any) => r.expo_push_token),
    ),
  ];
  if (deadTokens.length) {
    await admin.from('push_tokens').delete().in('expo_push_token', deadTokens);
  }
  return { checked: ids.length, removed: deadTokens.length };
}

// ---------------------------------------------------------------------------
// Direct event types (triggers / dedicated crons)
async function buildTargets(admin: any, type: string, record: any) {
  const pubName = record.pub_id ? await getPubName(admin, record.pub_id) : null;

  switch (type) {
    case 'transaction_validated':
      return [record.user_id].filter(Boolean).map(uid => ({
        user_id: uid,
        type,
        pub_id: record.pub_id,
        title: `¡Has ganado ${record.points} puntos!`,
        body: pubName
          ? `Suma ${record.points} puntos en ${pubName}`
          : 'Puntos añadidos a tu cuenta',
        data: { pubId: record.pub_id },
      }));

    case 'raffle_winner': {
      const raffleName = await getRaffleName(admin, record.raffle_id);
      return [record.user_id].filter(Boolean).map(uid => ({
        user_id: uid,
        type,
        pub_id: record.pub_id,
        title: '¡Enhorabuena, has ganado!',
        body: `Has ganado ${raffleName ?? 'el sorteo'}${pubName ? ` en ${pubName}` : ''}`,
        data: { pubId: record.pub_id },
      }));
    }

    case 'pub_now_open': {
      // Fired by trg_pub_now_open when the scheduler flips is_opened → true.
      const userIds = await engagedUserIds(admin, record.pub_id);
      const targets = [];
      for (const uid of userIds) {
        const reward = await rewardContext(admin, uid, record.pub_id);
        targets.push({
          user_id: uid,
          type,
          pub_id: record.pub_id,
          title: `${pubName ?? 'Tu pub'} acaba de abrir`,
          body: reward?.next
            ? `Te faltan ${reward.next.points_cost - reward.points} puntos para ${reward.next.name}`
            : reward?.affordable
              ? `¡Ya puedes canjear ${reward.affordable.name}!`
              : 'Suma puntos con tu próxima consumición',
          data: { pubId: record.pub_id },
          dedupeKey: `nowopen:${record.pub_id}:${madridParts().dayStamp}`,
        });
      }
      return targets;
    }

    case 'promotion_created': {
      const userIds = await engagedUserIds(admin, record.pub_id);
      return userIds.map(uid => ({
        user_id: uid,
        type,
        pub_id: record.pub_id,
        title: `Nueva promoción en ${pubName ?? 'tu pub'}`,
        body: record.name ?? 'Descúbrela en la app',
        data: { pubId: record.pub_id },
      }));
    }

    case 'event_created': {
      const userIds = await engagedUserIds(admin, record.pub_id);
      const startsAt = record.starts_at ? new Date(record.starts_at) : null;
      const when =
        startsAt && !Number.isNaN(startsAt.getTime())
          ? new Intl.DateTimeFormat('es-ES', {
              dateStyle: 'medium',
              timeStyle: 'short',
              timeZone: 'Europe/Madrid',
            }).format(startsAt)
          : null;
      return userIds.map(uid => ({
        user_id: uid,
        type,
        pub_id: record.pub_id,
        title: `Nuevo evento en ${pubName ?? 'tu pub'}`,
        body: `${record.title ?? 'Nuevo evento'}${when ? ` — ${when}` : ''}`,
        data: { pubId: record.pub_id, eventId: record.event_id },
        dedupeKey: `event_created:${record.event_id}`,
      }));
    }

    case 'reengagement': {
      // Tiered win-back: ≥4 days inactive, minimum 4 days between nudges.
      const cutoff = new Date(Date.now() - 4 * 86400e3).toISOString();
      const { data: inactive } = await admin
        .from('profiles')
        .select('id, last_seen_at, total_points_earned')
        .lt('last_seen_at', cutoff);
      if (!inactive?.length) return [];

      const ids = inactive.map((p: any) => p.id);
      const { data: recent } = await admin
        .from('push_log')
        .select('user_id')
        .eq('type', 'reengagement')
        .in('user_id', ids)
        .gt('sent_at', new Date(Date.now() - 4 * 86400e3).toISOString());
      const nudged = new Set((recent ?? []).map((r: any) => r.user_id));

      const now = Date.now();
      return inactive
        .filter((p: any) => !nudged.has(p.id))
        .map((p: any) => {
          const days = Math.floor((now - new Date(p.last_seen_at).getTime()) / 86400e3);
          const points = p.total_points_earned ?? 0;
          const soft = points > 0;
          const body =
            days >= 30
              ? 'Hace tiempo que no te vemos — tus puntos siguen esperándote'
              : days >= 14
                ? soft
                  ? `Han pasado ${days} días — tus ${points} puntos acumulados no se canjean solos`
                  : 'Hace dos semanas que no pasas — descubre lo nuevo en tus pubs'
                : days >= 7
                  ? soft
                    ? `Una semana sin verte — tienes ${points} puntos esperándote`
                    : 'Una semana sin pasar — tu pub te echa de menos'
                  : soft
                    ? `Tienes ${points} puntos esperándote en tus pubs`
                    : 'Descubre las promociones cerca de ti';
          return {
            user_id: p.id,
            type,
            title: 'Te echamos de menos',
            body,
            data: {},
          };
        });
    }

    case 'points_reminder': {
      // Weekly nudge (Friday cron): each user's highest-balance pub and their
      // next reward. Throttled to once every 6 days per user.
      const throttle = new Date(Date.now() - 6 * 86400e3).toISOString();
      const [{ data: balances }, { data: activePubs }] = await Promise.all([
        admin.from('user_pub_points').select('user_id, pub_id, points').gt('points', 0),
        admin.from('pubs').select('id, name').eq('is_active', true),
      ]);
      const pubNameById = new Map((activePubs ?? []).map((p: any) => [p.id, p.name]));

      const bestByUser = new Map<string, { pub_id: string; points: number }>();
      for (const row of balances ?? []) {
        if (!pubNameById.has(row.pub_id)) continue;
        const cur = bestByUser.get(row.user_id);
        if (!cur || row.points > cur.points) bestByUser.set(row.user_id, row);
      }
      if (!bestByUser.size) return [];

      const { data: recent } = await admin
        .from('profiles')
        .select('id')
        .in('id', [...bestByUser.keys()])
        .gte('points_reminder_notified_at', throttle);
      const skip = new Set((recent ?? []).map((p: any) => p.id));
      const entries = [...bestByUser.entries()].filter(([id]) => !skip.has(id));
      if (!entries.length) return [];

      const pubIds = [...new Set(entries.map(([, v]) => v.pub_id))];
      const productsByPub = await productsForPubs(admin, pubIds);

      return entries.map(([userId, entry]) => {
        const pubName = pubNameById.get(entry.pub_id) ?? 'tu pub';
        const prods = productsByPub.get(entry.pub_id) ?? [];
        const next = prods.find((p: any) => p.points_cost > entry.points);
        const affordable = [...prods].reverse().find((p: any) => p.points_cost <= entry.points);
        return {
          user_id: userId,
          type,
          pub_id: entry.pub_id,
          title: 'Tus puntos te esperan',
          body: next
            ? `Tienes ${entry.points} puntos en ${pubName} — te quedan ${next.points_cost - entry.points} para conseguir ${next.name}`
            : affordable
              ? `Tienes ${entry.points} puntos en ${pubName} — ¡ya puedes canjear ${affordable.name}!`
              : `Tienes ${entry.points} puntos esperándote en ${pubName}`,
          data: { pubId: entry.pub_id },
        };
      });
    }

    default:
      console.warn('Unknown push event type:', type);
      return [];
  }
}

// ---------------------------------------------------------------------------
// Shared helpers
async function tokensFor(admin: any, userIds: string[]) {
  const map = new Map<string, string[]>();
  if (!userIds?.length) return map;
  const { data: tokens } = await admin
    .from('push_tokens')
    .select('user_id, expo_push_token')
    .in('user_id', userIds);
  for (const t of tokens ?? []) {
    const list = map.get(t.user_id) ?? [];
    list.push(t.expo_push_token);
    map.set(t.user_id, list);
  }
  return map;
}

// Users who favorited the pub, have points there, or visited in the last 90d.
async function engagedUserIds(admin: any, pubId: string): Promise<string[]> {
  if (!pubId) return [];
  const since = new Date(Date.now() - 90 * 86400e3).toISOString();
  const [{ data: favorites }, { data: points }, { data: visits }] = await Promise.all([
    admin.from('user_favorites').select('user_id').eq('pub_id', pubId),
    admin.from('user_pub_points').select('user_id').eq('pub_id', pubId).gt('points', 0),
    admin.from('pub_transactions').select('user_id').eq('pub_id', pubId).gt('created_at', since),
  ]);
  return [
    ...new Set(
      [...(favorites ?? []), ...(points ?? []), ...(visits ?? [])].map((r: any) => r.user_id),
    ),
  ];
}

// Reward context for a user at a pub: current points + next/affordable reward.
async function rewardContext(admin: any, userId: string, pubId: string) {
  const { data: balance } = await admin
    .from('user_pub_points')
    .select('points')
    .eq('user_id', userId)
    .eq('pub_id', pubId)
    .maybeSingle();
  if (!balance) return null;
  const productsByPub = await productsForPubs(admin, [pubId]);
  const prods = productsByPub.get(pubId) ?? [];
  return {
    points: balance.points,
    next: prods.find((p: any) => p.points_cost > balance.points),
    affordable: [...prods].reverse().find((p: any) => p.points_cost <= balance.points),
  };
}

async function productsForPubs(admin: any, pubIds: string[]) {
  const { data: products } = await admin
    .from('products')
    .select('pub_id, name, points_cost')
    .in('pub_id', pubIds)
    .eq('is_available', true)
    .not('points_cost', 'is', null)
    .order('points_cost', { ascending: true });
  const map = new Map<string, any[]>();
  for (const p of products ?? []) {
    const list = map.get(p.pub_id) ?? [];
    list.push(p);
    map.set(p.pub_id, list);
  }
  return map;
}

async function getPubName(admin: any, pubId: string): Promise<string | null> {
  const { data } = await admin.from('pubs').select('name').eq('id', pubId).single();
  return data?.name ?? null;
}

async function getRaffleName(admin: any, raffleId: string): Promise<string | null> {
  if (!raffleId) return null;
  const { data } = await admin.from('raffles').select('name').eq('id', raffleId).single();
  return data?.name ?? null;
}

function isoWeek(d: Date) {
  const date = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  date.setUTCDate(date.getUTCDate() + 4 - (date.getUTCDay() || 7));
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  return Math.ceil(((date.getTime() - yearStart.getTime()) / 86400e3 + 1) / 7);
}
