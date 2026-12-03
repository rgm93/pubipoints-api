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
        createPayment: req => call('monei-payment/create', req, false),
        confirmPayment: req => call('monei-payment/confirm', req, false),
        getPaymentStatus: req => call('monei-payment/status', req, false),
        validateBrewpay: req => call('validate-brewpay', {
            transactionCode: req.transactionCode,
        }),
        validateNfcTransaction: req => call('validate-nfc-transaction', {
            transactionCode: req.transactionCode,
            nfcTagId: req.nfcTagId,
            userLatitude: req.userLatitude,
            userLongitude: req.userLongitude,
        }),
        awardPoints: req => call('validate-drinks', {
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
    };
}
