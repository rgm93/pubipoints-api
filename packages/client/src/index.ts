/**
 * Cliente oficial de PubiPoints (Pubify).
 *
 * Llama a las edge functions del proyecto Supabase compartido. Sin dependencias
 * de Node: funciona en Vite (web) y en Expo/React Native usando `fetch`.
 */

export interface PubiPointsClientOptions {
  /**
   * URL base de las edge functions.
   * Por defecto: proyecto Supabase compartido de Pubify.
   */
  baseUrl?: string;
  /**
   * Clave anónima del proyecto Supabase (header `apikey`). Opcional: las
   * funciones con `verify_jwt = false` no la necesitan, pero Supabase la
   * exige en el gateway para la mayoría de endpoints.
   */
  anonKey?: string;
  /**
   * Devuelve el access token del usuario autenticado (p.ej. desde
   * `supabase.auth.getSession()`). Necesario para endpoints con auth.
   */
  getAccessToken?: () => Promise<string | null> | string | null;
}

export class PubiPointsError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'PubiPointsError';
    this.status = status;
  }
}

// ---------- Tipos de request/response (deducidos de las edge functions) ----------

export interface CreatePaymentRequest {
  amount: number;
  currency: string;
  orderId: string;
  description: string;
  userId: string;
  paymentMethod: string;
  pubId?: string;
}

export interface CreatePaymentResponse {
  paymentId: string;
  clientSecret: string;
  redirectUrl: string;
  status: string;
}

export interface ConfirmPaymentRequest {
  paymentId: string;
  paymentToken?: string;
  userId: string;
}

export interface PaymentStatusRequest {
  paymentId: string;
}

export interface ValidateTransactionRequest {
  transactionCode: string | number;
}

export interface ValidateTransactionResponse {
  success: boolean;
  transaction: {
    id: string;
    points: number;
    isPointsPayment: boolean;
    customer?: string;
  };
}

export interface ValidateNfcTransactionRequest {
  transactionCode: string;
  nfcTagId: string;
  userLatitude?: number;
  userLongitude?: number;
}

export interface AwardPointsRequest {
  clientUserId: string;
  businessId: string;
  points: number;
  code: string;
  waiterUserId?: string;
}

export interface AwardPointsResponse {
  ok: boolean;
}

export interface BusinessSummary {
  id: string;
  name: string;
  slug: string;
  logo_url: string | null;
  description: string | null;
  points_per_euro: number;
  is_active: boolean;
  validation_mode: string;
}

export interface GetBusinessByNfcTagRequest {
  tagId: string;
}

export interface GetBusinessByNfcTagResponse {
  success: boolean;
  pub: BusinessSummary;
  nfcTag: {
    id: string;
    location_name: string | null;
    latitude: number | null;
    longitude: number | null;
    location_radius_meters: number | null;
  };
}

export interface GenerateWalletPassRequest {
  pubId: string;
  platform?: 'apple' | 'google';
  forceRefresh?: boolean;
}

export interface GenerateWalletPassResponse {
  success: boolean;
  url?: string;
  cached?: boolean;
  error?: string;
  [key: string]: unknown;
}

export interface CancelTransactionRequest {
  transactionId: string;
}

export interface CancelTransactionResponse {
  success: boolean;
  message: string;
  pubId: string;
}

export interface RevokeTransactionRequest {
  transactionId: string;
  reason?: string;
}

export interface RevokeTransactionResponse {
  success: boolean;
  transaction: {
    id: string;
    pointsRevoked: number;
    reason?: string;
  };
}

export interface DeleteAccountResponse {
  success: boolean;
}

export interface VerifyRecaptchaRequest {
  token: string;
}

export interface VerifyRecaptchaResponse {
  success: boolean;
  score?: number;
  error?: string;
}

// ---------- Cliente ----------

const DEFAULT_BASE_URL = 'https://flyqqxrkgebekbcrloxy.supabase.co/functions/v1';

export interface PubiPointsClient {
  createPayment(req: CreatePaymentRequest): Promise<CreatePaymentResponse>;
  confirmPayment(req: ConfirmPaymentRequest): Promise<Record<string, unknown>>;
  getPaymentStatus(req: PaymentStatusRequest): Promise<Record<string, unknown>>;
  validateBrewpay(req: ValidateTransactionRequest): Promise<ValidateTransactionResponse>;
  validateNfcTransaction(req: ValidateNfcTransactionRequest): Promise<ValidateTransactionResponse>;
  awardPoints(req: AwardPointsRequest): Promise<AwardPointsResponse>;
  getPubByNfcTag(req: GetBusinessByNfcTagRequest): Promise<GetBusinessByNfcTagResponse>;
  generateWalletPass(req: GenerateWalletPassRequest): Promise<GenerateWalletPassResponse>;
  cancelTransaction(req: CancelTransactionRequest): Promise<CancelTransactionResponse>;
  revokeBrewpay(req: RevokeTransactionRequest): Promise<RevokeTransactionResponse>;
  deleteAccount(): Promise<DeleteAccountResponse>;
  verifyRecaptcha(req: VerifyRecaptchaRequest): Promise<VerifyRecaptchaResponse>;
}

export function createPubiPointsClient(options: PubiPointsClientOptions = {}): PubiPointsClient {
  const baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/$/, '');

  async function call<T>(path: string, body?: unknown, requireAuth = true): Promise<T> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (options.anonKey) {
      headers['apikey'] = options.anonKey;
    }
    if (options.getAccessToken) {
      const token = await options.getAccessToken();
      if (token) {
        headers['Authorization'] = `Bearer ${token}`;
      } else if (requireAuth) {
        throw new PubiPointsError('No hay sesión activa (access token no disponible)', 401);
      }
    } else if (options.anonKey) {
      headers['Authorization'] = `Bearer ${options.anonKey}`;
    }

    const res = await fetch(`${baseUrl}/${path}`, {
      method: 'POST',
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });

    const text = await res.text();
    let data: unknown;
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { error: text };
    }

    if (!res.ok) {
      const message =
        (data as { error?: string }).error ?? `Error ${res.status} en ${path}`;
      throw new PubiPointsError(message, res.status);
    }
    return data as T;
  }

  return {
    createPayment: req =>
      call<CreatePaymentResponse>('monei-payment/create', req, false),
    confirmPayment: req =>
      call<Record<string, unknown>>('monei-payment/confirm', req, false),
    getPaymentStatus: req =>
      call<Record<string, unknown>>('monei-payment/status', req, false),
    validateBrewpay: req =>
      call<ValidateTransactionResponse>('validate-brewpay', {
        transactionCode: req.transactionCode,
      }),
    validateNfcTransaction: req =>
      call<ValidateTransactionResponse>('validate-nfc-transaction', {
        transactionCode: req.transactionCode,
        nfcTagId: req.nfcTagId,
        userLatitude: req.userLatitude,
        userLongitude: req.userLongitude,
      }),
    awardPoints: req =>
      call<AwardPointsResponse>('validate-drinks', {
        client_user_id: req.clientUserId,
        pub_id: req.businessId,
        points: req.points,
        code: req.code,
        waiter_user_id: req.waiterUserId,
      }),
    getPubByNfcTag: req =>
      call<GetBusinessByNfcTagResponse>('get-pub-by-nfc-tag', { tagId: req.tagId }, false),
    generateWalletPass: req =>
      call<GenerateWalletPassResponse>('generate-wallet-pass', {
        pub_id: req.pubId,
        platform: req.platform ?? 'apple',
        force_refresh: req.forceRefresh ?? false,
      }),
    cancelTransaction: req =>
      call<CancelTransactionResponse>('cancel-transaction', {
        transactionId: req.transactionId,
      }),
    revokeBrewpay: req =>
      call<RevokeTransactionResponse>('revoke-brewpay', {
        transactionId: req.transactionId,
        reason: req.reason,
      }),
    deleteAccount: () => call<DeleteAccountResponse>('delete-account'),
    verifyRecaptcha: req =>
      call<VerifyRecaptchaResponse>('verify-recaptcha-v3', { token: req.token }, false),
  };
}
