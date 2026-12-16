/**
 * Cliente oficial de PubiPoints (Pubify).
 *
 * Llama a las edge functions del proyecto Supabase compartido. Sin dependencias
 * de Node: funciona en Vite (web) y en Expo/React Native usando `fetch`.
 */
export class PubiPointsError extends Error {
    constructor(message, status) {
        super(message);
        this.name = 'PubiPointsError';
        this.status = status;
    }
}
// ---------- Cliente ----------
const DEFAULT_BASE_URL = 'https://flyqqxrkgebekbcrloxy.supabase.co/functions/v1';
function mapPubEvent(input) {
    const row = input;
    return {
        id: row.id,
        pubId: row.pub_id,
        title: row.title,
        description: row.description ?? null,
        eventType: row.event_type,
        url: row.url ?? null,
        imageUrl: row.image_url ?? null,
        startsAt: row.starts_at,
        endsAt: row.ends_at ?? null,
        isActive: row.is_active,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}
function pubEventPayload(req) {
    const payload = {};
    if (req.id !== undefined)
        payload.id = req.id;
    if (req.pubId !== undefined)
        payload.pub_id = req.pubId;
    if (req.title !== undefined)
        payload.title = req.title;
    if (req.description !== undefined)
        payload.description = req.description;
    if (req.eventType !== undefined)
        payload.event_type = req.eventType;
    if (req.url !== undefined)
        payload.url = req.url;
    if (req.imageUrl !== undefined)
        payload.image_url = req.imageUrl;
    if (req.startsAt !== undefined)
        payload.starts_at = req.startsAt;
    if (req.endsAt !== undefined)
        payload.ends_at = req.endsAt;
    if (req.isActive !== undefined)
        payload.is_active = req.isActive;
    return payload;
}
export function createPubiPointsClient(options = {}) {
    const baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/$/, '');
    async function call(path, body, requireAuth = true) {
        const headers = { 'Content-Type': 'application/json' };
        if (options.anonKey) {
            headers['apikey'] = options.anonKey;
        }
        if (options.getAccessToken) {
            const token = await options.getAccessToken();
            if (token) {
                headers['Authorization'] = `Bearer ${token}`;
            }
            else if (requireAuth) {
                throw new PubiPointsError('No hay sesión activa (access token no disponible)', 401);
            }
        }
        else if (options.anonKey) {
            headers['Authorization'] = `Bearer ${options.anonKey}`;
        }
        const res = await fetch(`${baseUrl}/${path}`, {
            method: 'POST',
            headers,
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        const text = await res.text();
        let data;
        try {
            data = text ? JSON.parse(text) : {};
        }
        catch {
            data = { error: text };
        }
        if (!res.ok) {
            const message = data.error ?? `Error ${res.status} en ${path}`;
            throw new PubiPointsError(message, res.status);
        }
        return data;
    }
    return {
        validateBrewpay: req => call('validate-brewpay', {
            transactionCode: req.transactionCode,
        }),
        validateNfcTransaction: req => call('validate-nfc-transaction', {
            transactionCode: req.transactionCode,
            nfcTagId: req.nfcTagId,
            userLatitude: req.userLatitude,
            userLongitude: req.userLongitude,
        }),
        awardPoints: req => call('validate-drink', {
            client_user_id: req.clientUserId,
            pub_id: req.businessId,
            points: req.points,
            code: req.code,
            waiter_user_id: req.waiterUserId,
        }),
        getPubByNfcTag: req => call('get-pub-by-nfc-tag', { tagId: req.tagId }, false),
        generateWalletPass: req => call('generate-wallet-pass', {
            pub_id: req.pubId,
            platform: req.platform ?? 'apple',
            force_refresh: req.forceRefresh ?? false,
        }),
        cancelTransaction: req => call('cancel-transaction', {
            transactionId: req.transactionId,
        }),
        revokeBrewpay: req => call('revoke-brewpay', {
            transactionId: req.transactionId,
            reason: req.reason,
        }),
        deleteAccount: () => call('delete-account'),
        verifyRecaptcha: req => call('verify-recaptcha-v3', { token: req.token }, false),
        enterRaffle: async (req) => {
            const data = await call('enter-raffle', {
                raffle_id: req.raffleId,
            });
            return {
                success: data.success,
                entryId: data.entry_id,
                raffleId: data.raffle_id,
                pointsSpent: data.points_spent,
                remainingPoints: data.remaining_points,
            };
        },
        listPubEvents: async (req) => {
            const data = await call('list-pub-events', {
                pub_id: req.pubId,
                from: req.from,
                to: req.to,
                include_inactive: req.includeInactive ?? false,
            }, false);
            return { events: (data.events ?? []).map(mapPubEvent) };
        },
        upsertPubEvent: async (req) => {
            const data = await call('upsert-pub-event', pubEventPayload(req));
            return { event: mapPubEvent(data.event) };
        },
        deletePubEvent: req => call('delete-pub-event', { event_id: req.eventId }),
        drawRaffleWinners: req => call('raffle-management', {
            action: 'draw_winners',
            raffleId: req.raffleId,
            pubId: req.pubId,
            force: req.force === true,
        }),
    };
}
