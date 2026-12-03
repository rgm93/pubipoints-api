# PubiPoints API

API compartida de pagos y fidelización del ecosistema **Pubify**. Centraliza las
edge functions que hoy consumen `brew-pay-web-app` y `brew-pay-native-app` con
código duplicado, y las documenta como una API reusable por otros negocios.

El repo contiene tres cosas:

| Pieza | Descripción |
| --- | --- |
| `supabase/functions/` | Las edge functions (copiadas de `brew-pay-web-app`, más `delete-account` de `brew-pay-native-app`) |
| `openapi.yaml` | Spec OpenAPI 3 de todos los endpoints |
| `packages/client/` | Cliente TypeScript tipado, sin dependencias de Node (funciona en Vite y Expo/RN) |

> **Migración gradual**: las funciones siguen desplegadas en el mismo proyecto
> Supabase (`flyqqxrkgebekbcrloxy`), así que las URLs no cambian. Las copias en
> `brew-pay-web-app` no se borran hasta completar la migración.

## Instalar el cliente

Desde GitHub, fijado a un tag:

```jsonc
// package.json
{
  "dependencies": {
    "pubipoints": "github:rgm93/pubipoints-api#v1.0.0"
  }
}
```

```bash
npm install   # o yarn / bun / pnpm
```

## Uso

```ts
import { createPubiPointsClient } from 'pubipoints';
import { supabase } from './integrations/supabase/client';

const pubipoints = createPubiPointsClient({
  anonKey: import.meta.env.VITE_SUPABASE_ANON_KEY,
  getAccessToken: async () => (await supabase.auth.getSession()).data.session?.access_token ?? null,
});

// Cancelar una transacción pendiente
await pubipoints.cancelTransaction({ transactionId });

// Crear y confirmar un pago MONEI
const payment = await pubipoints.createPayment({
  amount: 5.5, currency: 'EUR', orderId, description, userId, paymentMethod: 'card', pubId,
});
await pubipoints.confirmPayment({ paymentId: payment.paymentId, userId });

// Fidelización
await pubipoints.validateBrewpay({ transactionCode });
await pubipoints.validateNfcTransaction({ transactionCode, nfcTagId, userLatitude, userLongitude });
await pubipoints.awardPoints({ clientUserId, businessId, points, code });
await pubipoints.revokeBrewpay({ transactionId, reason });

// NFC / wallet / cuenta
const { pub } = await pubipoints.getPubByNfcTag({ tagId });
const pass = await pubipoints.generateWalletPass({ pubId, platform: 'apple' });
await pubipoints.deleteAccount();
```

Todos los tipos de request/response están exportados (`CreatePaymentRequest`,
`ValidateTransactionResponse`, …). Los errores lanzan `PubiPointsError` con
`status` y `message`.

## Desplegar las funciones

Las funciones se despliegan al proyecto compartido con Supabase CLI:

```bash
supabase login
supabase link --project-ref flyqqxrkgebekbcrloxy
supabase functions deploy               # todas
supabase functions deploy cancel-transaction   # una sola
```

Los secrets (MONEI, wallet, service role…) viven en el proyecto Supabase
(`supabase secrets set`); **nunca se commitean en este repo**. Las migraciones
de base de datos se mantienen en `brew-pay-web-app/supabase/migrations`.

## Versionado

- La spec y el cliente siguen semver. El cliente se consume con tags de git:
  `github:rgm93/pubipoints-api#v1.0.0`.
- Cambios breaking en un endpoint → nueva versión mayor y tag nuevo; las apps
  actualizan el tag cuando estén listas.
- Tras mergear a `main`, crear el tag: `git tag vX.Y.Z && git push origin vX.Y.Z`.

## CI

Cada PR valida la spec (`openapi.yaml`) y hace typecheck del cliente
(`.github/workflows/ci.yml`).
