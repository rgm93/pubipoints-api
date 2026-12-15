# PubiPoints API (`pubipoints-api`)

API compartida de pagos y fidelización del ecosistema **Pubify**: edge functions
Supabase, spec OpenAPI y cliente TypeScript consumido vía `github:` por las apps
(web, nativa y, en el futuro, otros negocios).

- Repo: https://github.com/rgm93/pubipoints-api
- Package name: `pubipoints` (instalado vía tags `github:rgm93/pubipoints-api#vX.Y.Z`; admin usa `#v1.1.0`, web/native `#v1.0.0`)

## Stack

Supabase Edge Functions (Deno), OpenAPI 3, TypeScript sin dependencias de Node
(cliente basado en `fetch`, válido para Vite y Expo/React Native).

## Comandos

```bash
npm install
npm run typecheck   # typecheck del cliente (packages/client)
npm run build       # genera packages/client/dist (commiteado: los installs
                    # vía github: no ejecutan build)
```

No hay tests automatizados; la CI valida la spec y el typecheck.

## Estructura

- `supabase/functions/` — edge functions. Copia de `brew-pay-web-app` +
  `delete-account` (de `brew-pay-native-app`). NO borrar los orígenes: la
  migración es gradual y las URLs no cambian (mismo proyecto Supabase
  `flyqqxrkgebekbcrloxy`).
- `supabase/config.toml` — `verify_jwt` por función, replicando las configs de
  web-app y native-app.
- `openapi.yaml` — spec de todos los endpoints, paths `/v1/<function>`.
- `packages/client/src/index.ts` — cliente tipado (`createPubiPointsClient`).
  `packages/client/dist/` se commitea porque los installs desde git no compilan.

## Convenciones

- Commits y docs en español, estilo `fix:` / `feat:` / `chore:`.
- Marca visible: **Pubify**.
- No inventar endpoints: la spec documenta lo que las funciones realmente hacen.
- Spec agnóstica de negocio: "negocio" en vez de "pub" salvo en nombres de
  campos reales (`pub_id`, etc.), que no cambian.
- **Nunca** commitear secretos (service keys, tokens de wallet). Las
  funciones leen los secrets del proyecto Supabase en runtime.
- No desplegar a Supabase desde sesiones cloud salvo petición explícita: solo
  código y PRs.
- Al modificar `packages/client/src`, regenerar `dist` (`npm run build`) y
  commitearlo.

## Ecosistema Pubify

Ver `PUBIFY.md` en `brew-pay-web-app`. Repos hermanos: `brew-pay-web-app`
(posee las migraciones de BD), `brew-pay-native-app`, `brew-pay-web-admin-app`,
`brew-pay-landing-page`.

## Funciones en producción FUERA del scope de esta API

El proyecto Supabase `flyqqxrkgebekbcrloxy` es compartido con KaraoPub. Estas
funciones están desplegadas pero NO forman parte de PubiPoints — no copiarlas
ni migrarlas aquí:

- `create-product-with-variants`, `calculate-pub-status`, `admin-pubs-user`,
  `pub-websocket` — sin fuente en los repos de Pubify; presumiblemente de
  KaraoPub. No tocar.
- `pub-scheduler`, `pub-status-monitor` — infra de cron compartida; su fuente
  queda en `brew-pay-web-app/supabase/functions` por la dependencia de KaraoPub.
- `validate-nfc` — legacy de native, solo existe como fallback de
  `validate-nfc-transaction`; no migrar, desaparecerá con el fallback.
