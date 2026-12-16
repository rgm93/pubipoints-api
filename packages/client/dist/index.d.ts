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
export declare class PubiPointsError extends Error {
    status: number;
    constructor(message: string, status: number);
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
export declare function createPubiPointsClient(options?: PubiPointsClientOptions): PubiPointsClient;
