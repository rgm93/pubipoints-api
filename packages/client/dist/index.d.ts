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
export declare function createPubiPointsClient(options?: PubiPointsClientOptions): PubiPointsClient;
