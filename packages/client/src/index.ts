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

export type PubEventType = 'concert' | 'talk' | 'karaoke' | 'party' | 'promotion' | 'other';

export interface PubEvent {
  id: string;
  pubId: string;
  title: string;
  description: string | null;
  eventType: PubEventType;
  url: string | null;
  imageUrl: string | null;
  startsAt: string;
  endsAt: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface EnterRaffleRequest {
  raffleId: string;
}

export interface EnterRaffleResponse {
  success: boolean;
  entryId: string;
  raffleId: string;
  pointsSpent: number;
  remainingPoints: number;
}

export interface ListPubEventsRequest {
  pubId: string;
  from?: string;
  to?: string;
  includeInactive?: boolean;
}

export interface ListPubEventsResponse {
  events: PubEvent[];
}

export interface UpsertPubEventRequest {
  id?: string;
  pubId?: string;
  title?: string;
  description?: string | null;
  eventType?: PubEventType;
  url?: string | null;
  imageUrl?: string | null;
  startsAt?: string;
  endsAt?: string | null;
  isActive?: boolean;
}

export interface UpsertPubEventResponse {
  event: PubEvent;
}

export interface DeletePubEventRequest {
  eventId: string;
}

export interface DeletePubEventResponse {
  success: boolean;
}

// ---------- Gestión de sorteos (owners) ----------

export interface DrawRaffleWinnersRequest {
  raffleId: string;
  pubId: string;
  /** Permite finalizar el sorteo antes de end_date (solo dueño del negocio). */
  force?: boolean;
}

export interface RaffleWinnerProfile {
  id: string;
  display_name: string;
  email: string;
}

export interface DrawRaffleWinnersResponse {
  success: boolean;
  winners: RaffleWinnerProfile[];
  message?: string;
}

// ---------- Cliente ----------

const DEFAULT_BASE_URL = 'https://flyqqxrkgebekbcrloxy.supabase.co/functions/v1';

export interface PubiPointsClient {
  validateBrewpay(req: ValidateTransactionRequest): Promise<ValidateTransactionResponse>;
  validateNfcTransaction(req: ValidateNfcTransactionRequest): Promise<ValidateTransactionResponse>;
  awardPoints(req: AwardPointsRequest): Promise<AwardPointsResponse>;
  getPubByNfcTag(req: GetBusinessByNfcTagRequest): Promise<GetBusinessByNfcTagResponse>;
  generateWalletPass(req: GenerateWalletPassRequest): Promise<GenerateWalletPassResponse>;
  cancelTransaction(req: CancelTransactionRequest): Promise<CancelTransactionResponse>;
  revokeBrewpay(req: RevokeTransactionRequest): Promise<RevokeTransactionResponse>;
  deleteAccount(): Promise<DeleteAccountResponse>;
  verifyRecaptcha(req: VerifyRecaptchaRequest): Promise<VerifyRecaptchaResponse>;
  enterRaffle(req: EnterRaffleRequest): Promise<EnterRaffleResponse>;
  listPubEvents(req: ListPubEventsRequest): Promise<ListPubEventsResponse>;
  upsertPubEvent(req: UpsertPubEventRequest): Promise<UpsertPubEventResponse>;
  deletePubEvent(req: DeletePubEventRequest): Promise<DeletePubEventResponse>;
  drawRaffleWinners(req: DrawRaffleWinnersRequest): Promise<DrawRaffleWinnersResponse>;
}

function mapPubEvent(input: unknown): PubEvent {
  const row = input as Record<string, any>;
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

function pubEventPayload(req: UpsertPubEventRequest): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  if (req.id !== undefined) payload.id = req.id;
  if (req.pubId !== undefined) payload.pub_id = req.pubId;
  if (req.title !== undefined) payload.title = req.title;
  if (req.description !== undefined) payload.description = req.description;
  if (req.eventType !== undefined) payload.event_type = req.eventType;
  if (req.url !== undefined) payload.url = req.url;
  if (req.imageUrl !== undefined) payload.image_url = req.imageUrl;
  if (req.startsAt !== undefined) payload.starts_at = req.startsAt;
  if (req.endsAt !== undefined) payload.ends_at = req.endsAt;
  if (req.isActive !== undefined) payload.is_active = req.isActive;
  return payload;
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
      call<AwardPointsResponse>('validate-drink', {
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
    enterRaffle: async req => {
      const data = await call<Record<string, any>>('enter-raffle', {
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
    listPubEvents: async req => {
      const data = await call<{ events?: unknown[] }>(
        'list-pub-events',
        {
          pub_id: req.pubId,
          from: req.from,
          to: req.to,
          include_inactive: req.includeInactive ?? false,
        },
        false,
      );
      return { events: (data.events ?? []).map(mapPubEvent) };
    },
    upsertPubEvent: async req => {
      const data = await call<{ event: unknown }>('upsert-pub-event', pubEventPayload(req));
      return { event: mapPubEvent(data.event) };
    },
    deletePubEvent: req =>
      call<DeletePubEventResponse>('delete-pub-event', { event_id: req.eventId }),
    drawRaffleWinners: req =>
      call<DrawRaffleWinnersResponse>('raffle-management', {
        action: 'draw_winners',
        raffleId: req.raffleId,
        pubId: req.pubId,
        force: req.force === true,
      }),
  };
}
