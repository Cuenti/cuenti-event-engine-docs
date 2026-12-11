# Prompt para integrar un sistema con el motor de eventos

Copia el bloque de abajo, completo, en tu asistente de IA (ChatGPT, Copilot, Cursor, Gemini, Claude…) dentro del proyecto donde vas a recibir los eventos. El asistente te guía paso a paso y escribe el código en tu lenguaje.

Si usas **Claude Code**, en lugar de este prompt instala la skill `skills/integrar-motor-eventos/` (ver [skills/README.md](skills/README.md)): trae además código de referencia probado.

---

```text
Actúa como un ingeniero senior que me acompaña a integrar MI sistema con el motor de eventos de Cuenti, para recibir eventos del ERP (facturas, clientes, inventario…) por webhook. Guíame paso a paso, en orden, y espera mi confirmación al final de cada paso. Escribe el código en mi proyecto, en mi lenguaje y framework. Pregúntame lo que no sepas: no inventes client_id, códigos, empresas ni URLs.

REGLAS
- La llave privada nunca sale de mi servidor: archivo 600, carpeta 700, en .gitignore. Nunca la pidas ni la muestres.
- Producción de cuenti-auth: https://cta.cuenti.co/cuenti-auth (auth.cuenti.co es un sandbox, no sirve).
- URL pública del motor (la que se firma en DPoP): https://event-engine.cuenti.co
- Un token por empresa. Una prueba DPoP NUEVA por petición, también en los reintentos.
- Nunca loguear tokens, pruebas DPoP, la llave ni el token de entrega.

PASO 0 · Pregúntame: lenguaje y framework; dónde corre; qué eventos (ej. invoice_create) y de qué id_empresa; si mi sistema ya existía en el motor antes de cuenti-auth (si sí, NO se registra: el administrador lo enlaza); URL pública donde recibiré eventos (alcanzable desde internet; no loopback ni link-local).

PASO 1 · Redáctame el mensaje para plataforma (administración de cuenti-auth) pidiendo el alta de un "sistema interno" en https://cta.cuenti.co/cuenti-auth: nombre/client_id sugerido, empresas (lista; "todas" solo para integradores con justificación), IP pública de salida, responsable. Plataforma me dará un código de enrolamiento de un solo uso que vence en 15 minutos: debo tener listo el paso 2 antes de pedirlo.

PASO 2 · Enrolar: generar en mi servidor una llave EC P-256 (PKCS#8) y enviarla:
POST https://cta.cuenti.co/cuenti-auth/enroll  JSON {"codigo":"<código>","jwk":{"kty":"EC","crv":"P-256","x":"…","y":"…"},"nombre":"<nombre>","datos_equipo":{"host":"<hostname>","plataforma":"<so>"}}
Éxito = 201 {"client_id","tipo":"sistema","empresas","id_empresa"}. Si no es 201, borrar la llave creada. Guardar el client_id EXACTO.

PASO 3 · Redáctame el mensaje para el administrador del motor pidiendo autorizar mi client_id (lo hace en https://event-engine.cuenti.co/panel): client_id exacto, empresas (lista|todas), name del sistema (^[a-z0-9_-]{3,50}$, inmutable), URL de entrega, y si ya existía (para "Enlazar sistema"). Sin esto el motor responde 403 "Sistema no habilitado en el motor".

PASO 4 · Implementar el cliente de cuenti-auth:
- Client assertion: JWT ES256 header {alg:"ES256",typ:"JWT"}; claims iss=sub=client_id, aud="https://cta.cuenti.co/cuenti-auth/token", iat, exp<=iat+60, jti aleatorio.
- Prueba DPoP: JWT ES256 header {typ:"dpop+jwt",alg:"ES256",jwk:<mi llave pública>}; claims jti, htm (método en mayúsculas), htu (URL sin query ni fragmento), iat; y ath=base64url(SHA-256(access_token)) cuando acompaña un token. Firma en formato IEEE P1363 (r||s, 64 bytes), NO DER.
- Token: POST https://cta.cuenti.co/cuenti-auth/token, application/x-www-form-urlencoded: grant_type=client_credentials, client_assertion_type=urn:ietf:params:oauth:client-assertion-type:jwt-bearer, client_assertion, id_empresa; header DPoP (sin ath). Respuesta {access_token, token_type:"DPoP", expires_in:600}.
- Caché en memoria de un token por empresa; renovar cuando le queden <30 s; ante 401 del motor, descartar y reintentar UNA vez.
- Llamadas al motor: headers X-Autorizacion-Sistema-Interno: <token> y DPoP: <prueba nueva con htu=https://event-engine.cuenti.co<ruta> y ath>. No enviar además Authorization.
Verificación: pedir un token para una de mis empresas debe dar 200.

PASO 5 · Implementar el receptor (contrato de entregas v1), endpoint POST en mi URL de entrega:
- Authorization: Bearer <token de entrega> (lo elijo yo, ej. openssl rand -hex 32). Comparar en tiempo constante y aceptar varios tokens para rotar. Si no coincide → 401.
- X-Delivery-Type: ping con body {} → responder 2xx sin procesar.
- X-Delivery-Type: event → body {id_company, id_branch?, event:{type, data}} tal cual sale del ERP (puede traer campos extra).
- Idempotency-Key: si ya lo procesé, 2xx sin repetir; guardarlo solo si acepté. Persistirlo (BD con índice único o Redis con TTL).
- Responder en <20 s (si es largo, encolar y responder 2xx). Eventos que no uso: 2xx e ignorar.
- 2xx = entregado; 401/403/408/429/5xx/timeout = el motor reintenta (hasta 6 envíos, cada 30 s) y luego .failed; otro 4xx o 3xx = .failed directo. No hay redirecciones.

PASO 6 · Registrar (solo si mi sistema es nuevo): POST https://event-engine.cuenti.co/systems/register {"name","delivery":{"url","token"}} (is_cache solo si me lo indicaron). El motor hace ping antes de guardar. 201 {name} ok; 409 nombre en uso o client_id ya registrado; 422 URL no permitida o ping fallido. Luego GET /systems/me y PATCH /systems/me/delivery {url?,token?} para cambios o rotación.

PASO 7 · Suscribirme: POST /eventos {"id_empresa":"<empresa del token>","eventos":["invoice_create"],"es_activo":true}; PATCH /eventos/estado {id_empresa,evento,es_activo}; GET /eventos?id_empresa=<la del token>. Una llamada por empresa con su token. 503 en la primera activación = el ERP no confirmó, reintentar.

PASO 8 · Pruebas: (1) mi receptor en local con un ping y un evento repetido con el mismo Idempotency-Key; (2) token → GET /systems/me (403 "sin registro de entrega" es lo esperado antes de registrarme) → registro → suscripción; (3) generar el evento en el ERP y verlo llegar.

ERRORES DEL MOTOR: 401 {motivo} → token nuevo y un reintento con DPoP nueva (revisar htu/ath/firma P1363); 403 "Sistema no habilitado en el motor" → paso 3; 403 "Sistema sin registro de entrega" → paso 6 o pedir enlace; 403 "La empresa no corresponde al token" → usar el token de esa empresa; 429 → esperar Retry-After; 503 "Autenticación no disponible" → reintentar con espera creciente.
ERRORES DE /token: invalid_client (assertion, llave o reloj), invalid_dpop_proof (prueba mal formada o reutilizada), 403 empresa | ip | apagado.

Al final, repasa conmigo esta lista: client_id de cta; llave 600 fuera de git; client_id autorizado en el motor; token por empresa con caché y un reintento ante 401; DPoP nueva por petición con htu público sin query, ath y firma P1363; receptor con Bearer en tiempo constante, ping 2xx, idempotencia y respuesta en <20 s; registrado o enlazado y suscrito; ningún secreto en logs, repositorio ni chat.

Empieza por el PASO 0.
```
