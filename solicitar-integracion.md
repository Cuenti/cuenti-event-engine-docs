# Cómo solicitar e implementar una integración con el motor de eventos (cuenti-auth)

> Para el equipo que construye un sistema (un backend) que quiere recibir eventos del ERP desde el motor de eventos de Cuenti.
> Actualizado: 2026-12-11.
>
> **¿Usas un asistente de IA?** Con Claude Code instala la skill [`skills/integrar-motor-eventos`](skills/README.md); con otro asistente pega el [prompt de integración](prompt-integracion.md). Te guía por estos mismos pasos y escribe el código en tu proyecto.

El motor no emite credenciales propias. Tu sistema se identifica con **cuenti-auth**: un token de *sistema interno* más una prueba **DPoP** en cada petición. Para usar el motor hacen falta dos permisos independientes:

1. **Alta en cuenti-auth**, que hace el equipo de plataforma de Cuenti. Te da tu `client_id`.
2. **Habilitación en el motor**, que hace el administrador del motor. Pone tu `client_id` en su lista blanca.

Con los dos permisos, tu sistema se registra solo en el motor y se suscribe a los eventos que necesita. Registrarse no requiere desplegar ni reiniciar nada del lado del motor.

## Datos de producción

| Qué | Valor |
|---|---|
| cuenti-auth (instancia de producción) | `https://cta.cuenti.co/cuenti-auth` |
| Motor de eventos (URL pública) | `https://event-engine.cuenti.co` |
| Contrato de entregas | [contrato-entregas-v1.md](contrato-entregas-v1.md) |
| Guía técnica completa | [guia-desarrollador.md](guia-desarrollador.md) |

> `auth.cuenti.co` es un sandbox. Un sistema dado de alta allí **no existe** en producción.

## Resumen del proceso

| Paso | Quién lo hace | Resultado |
|---|---|---|
| 1. Pedir el alta | Tu equipo pide, plataforma ejecuta | `client_id` y código de enrolamiento |
| 2. Generar y enrolar la llave | Tu equipo | Llave EC P-256 registrada en cuenti-auth |
| 3. Pedir la habilitación en el motor | Tu equipo pide, el administrador del motor ejecuta | `client_id` habilitado en el motor |
| 4. Obtener tokens | Tu sistema | Un token por empresa, de 10 minutos |
| 5. Registrar el sistema en el motor | Tu sistema | URL de entrega verificada |
| 6. Suscribirse a eventos | Tu sistema | Recibes eventos de esas empresas |
| 7. Recibir las entregas | Tu sistema | Respondes según el contrato v1 |

---

## 1. Pedir el alta en cuenti-auth

Escríbele al equipo de plataforma de Cuenti (administración de cuenti-auth) con esta plantilla:

```text
Asunto: Alta de sistema interno en cuenti-auth (producción, cta) para el motor de eventos

Nombre corto del sistema (será el client_id): <ej. nomina>
Tipo: Sistema que hace llamadas (sistema interno)
Instancia: https://cta.cuenti.co/cuenti-auth
Backend que va a llamar: event-engine (https://event-engine.cuenti.co)
Empresas: <lista de id_empresa>  |  todas  (si pides "todas", explica por qué)
Redes permitidas (opcional): <IP pública de salida de tu servidor>
Usuario técnico del ERP (opcional): <si aplica>
Responsable técnico: <nombre y canal de contacto>
```

Sobre las empresas:

- **Una lista explícita** es lo normal. Cada token se pide para una sola empresa, y cuenti-auth solo lo emite si esa empresa está en tu alta.
- **"todas"** es un permiso fuerte. Es solo para integradores o proxies que suscriben empresas nuevas sin aviso previo. Con "todas", cuenti-auth emite token para cualquier `id_empresa`, incluidas las empresas creadas después del alta.
- Si después necesitas una empresa que no está en tu lista, pídela a plataforma. Hasta que la agreguen, `/token` responde `403 empresa`.

Plataforma genera en la consola de cuenti-auth un **código de enrolamiento de un solo uso que vence a los 15 minutos**. Ten listo el paso 2 antes de pedirlo. El `client_id` final te lo devuelve el propio enrolamiento.

## 2. Generar la llave y enrolarla

Tu sistema se autentica con una llave **EC P-256** (algoritmo ES256) que genera tu propio servidor. La llave privada **nunca sale de tu servidor**: no la envíes a Cuenti, a un chat ni a git.

```sh
mkdir -p -m 700 /ruta/segura/cuenti-auth
openssl ecparam -name prime256v1 -genkey -noout \
  | openssl pkcs8 -topk8 -nocrypt -out /ruta/segura/cuenti-auth/sistema.pem
chmod 600 /ruta/segura/cuenti-auth/sistema.pem
```

Con el código registras tu llave pública en cuenti-auth:

```http
POST https://cta.cuenti.co/cuenti-auth/enroll
Content-Type: application/json

{ "codigo": "<código>", "jwk": { "kty": "EC", "crv": "P-256", "x": "…", "y": "…" },
  "nombre": "<nombre del sistema>", "datos_equipo": { "host": "<hostname>", "plataforma": "linux" } }
```

- **`201 { "client_id", "tipo": "sistema", "empresas", "id_empresa" }`**: quedaste enrolado. Guarda el `client_id` **exacto**: es el que usa todo lo demás.
- **Cualquier otra respuesta**: borra la llave recién creada, revisa el código (un solo uso, 15 minutos) y pide uno nuevo.
- Después plataforma pulsa «Editar» en la consola y fija tus empresas, IPs y usuario técnico. Revisa con ellos que no quede con «todas» si no lo necesitas.

La función `enrolar` de [`skills/integrar-motor-eventos/referencia/cuenti-auth.ts`](skills/integrar-motor-eventos/referencia/cuenti-auth.ts) hace la llave y el enrolamiento en un paso. Si pierdes la llave, avisa de inmediato a plataforma para que suspenda el sistema.

## 3. Pedir la habilitación en el motor

El alta en cuenti-auth no basta. El motor tiene su propia lista blanca de `client_id`, y sin ella todas tus llamadas responden `403 Sistema no habilitado en el motor`.

Envía al administrador del motor:

```text
Asunto: Habilitar client_id en el motor de eventos

client_id (exacto): <el que devolvió el enrolamiento>
Empresas en cuenti-auth: todas | lista
Nombre del sistema en el motor (name): <^[a-z0-9_-]{3,50}$, por ej. nomina>
¿Flujo is_cache?: no | sí (ver más abajo)
URL de entrega (solo el origen, por ej. https://nomina.cuenti.co): <...>
```

El administrador lo autoriza en el panel del motor (`https://event-engine.cuenti.co/panel`, «Sistemas autorizados»), y queda auditado. No hace falta desplegar ni reiniciar nada.

> **¿Tu sistema ya estaba registrado en el motor con el mecanismo anterior?** No te registres de nuevo. Pásale al administrador tu `name` actual y tu `client_id`: él los enlaza en el panel («Enlazar sistema») y conservas tu nombre, tus colas y tus suscripciones. Las credenciales anteriores (`cev_…`, la llave `rk_…` y la contraseña) ya no funcionan.

## 4. Obtener tokens en tu sistema

Cada token es de **una empresa** y dura **10 minutos** (`expires_in: 600`). Guárdalo en memoria, uno por empresa, y renuévalo unos 30 segundos antes de que venza. No pidas un token por cada llamada, y no precargues tokens de empresas que no vas a usar.

**Petición:**

```http
POST https://cta.cuenti.co/cuenti-auth/token
Content-Type: application/x-www-form-urlencoded
DPoP: <prueba DPoP para /token>

grant_type=client_credentials
&client_assertion_type=urn:ietf:params:oauth:client-assertion-type:jwt-bearer
&client_assertion=<JWT firmado con tu llave>
&id_empresa=<id de la empresa>
```

**Client assertion** (JWT ES256, encabezado `{"alg":"ES256","typ":"JWT"}`):

| Claim | Valor |
|---|---|
| `iss`, `sub` | tu `client_id` |
| `aud` | `https://cta.cuenti.co/cuenti-auth/token` |
| `iat` | ahora |
| `exp` | como máximo 60 s después de `iat` |
| `jti` | aleatorio y único; una assertion no se reutiliza |

**Prueba DPoP para `/token`.** Su encabezado es `{"typ":"dpop+jwt","alg":"ES256","jwk":<tu llave pública>}` y lleva estos claims:
- `jti`;
- `htm: "POST"`;
- `htu: "https://cta.cuenti.co/cuenti-auth/token"`;
- `iat`.

No lleva `ath`.

**Respuesta:** `{"access_token":"…","token_type":"DPoP","expires_in":600}`. Trata el token como opaco.

**Errores de `/token`:**

| Respuesta | Significa |
|---|---|
| `401 invalid_client` | assertion inválida, vencida o firmada con otra llave; revisa `client_id`, llave y reloj |
| `400/401 invalid_dpop_proof` | prueba DPoP mal formada o reutilizada |
| `403 empresa` | esa empresa no está en tu alta |
| `403 apagado` / `403 ip` | sistema suspendido, o tu IP no está en las redes permitidas |
| `429 slow_down` | espera lo que diga `Retry-After` |
| `503 temporarily_unavailable` | reintenta con espera creciente |

## 5. Llamar al motor

Toda llamada a `/systems/*` y `/eventos` lleva tu token y **una prueba DPoP nueva por petición**:

```http
X-Autorizacion-Sistema-Interno: <access_token>
DPoP: <prueba DPoP de esta petición>
```

El motor también acepta `Authorization: DPoP <access_token>`, pero usa una sola de las dos formas. Si mandas las dos responde `401 ambigua`, y un `Authorization: Bearer …` se rechaza.

La prueba DPoP de cada llamada al motor lleva:

| Claim | Valor |
|---|---|
| `htm` | el método de esa petición (`GET`, `POST`, `PATCH`) |
| `htu` | `https://event-engine.cuenti.co` + la ruta, **sin query ni fragmento** (por ej. `https://event-engine.cuenti.co/eventos`) |
| `ath` | base64url(SHA-256(access_token)), obligatorio |
| `iat`, `jti` | ahora, y un valor aleatorio único |

Firma siempre la URL pública `https://event-engine.cuenti.co`, aunque llegues por otra ruta de red. Cada reintento necesita una prueba nueva.

### 5.1 Registrar tu sistema (una sola vez)

```http
POST https://event-engine.cuenti.co/systems/register
Content-Type: application/json

{
  "name": "nomina",
  "delivery": { "url": "https://nomina.cuenti.co/eventos", "token": "<token que el motor te enviará en cada entrega>" },
  "is_cache": false
}
```

- **`name`:** cumple `^[a-z0-9_-]{3,50}$` y es inmutable, porque es la clave de tus colas y suscripciones.
- **`delivery.token`:** es el Bearer que el motor te enviará en cada entrega. Lo eliges tú y el motor lo guarda cifrado.
- **Ping previo:** antes de guardar, el motor hace un ping a tu URL (`X-Delivery-Type: ping`, body `{}`). Tu endpoint debe responder `2xx`.
- **`is_cache`:** es opcional y solo `true` tiene efecto. Con `true`, tu sistema recibe **todos** los eventos de `cola_eventos_erp2`, sin suscripciones ni filtro por empresa, y deja de recibir el flujo normal. Se define solo al registrar. Úsalo únicamente si te lo indicaron.
- **Respuestas:**

| Respuesta | Significa |
|---|---|
| `201 { "name": "nomina" }` | registro creado |
| `409 El nombre ya está en uso` | ese `name` ya existe |
| `409 Este sistema ya tiene registro de entrega` | tu `client_id` ya tiene un registro; hay uno por `client_id` |
| `422 La URL de entrega no está permitida` | la URL no pasó el control de URLs internas |
| `422 No se pudo verificar el sistema de entrega` | el ping no respondió `2xx` |
| `400 Body inválido` | sobran o faltan campos |

Después puedes:
- consultar tu registro con `GET /systems/me`;
- cambiar la URL o el token de entrega con `PATCH /systems/me/delivery` (`{ "url"?, "token"? }`, responde `204`).

### 5.2 Suscribirte a eventos

```http
POST https://event-engine.cuenti.co/eventos
Content-Type: application/json

{ "id_empresa": "149", "eventos": ["invoice_create", "quotation_create"], "es_activo": true }
```

- **`id_empresa`:** tiene que ser la empresa de tu token. Si no coincide, el motor responde `403 La empresa no corresponde al token` y no aplica nada. Para varias empresas, usa el token de cada una.
- **Formas del body:** acepta `evento` (uno) o `eventos` (lista).
  - Con un solo evento, responde `200`.
  - Con varios, el resultado viene por evento, y si hay resultados mixtos responde `207`.
- **`PATCH /eventos/estado`:** activa o desactiva una suscripción. `{ "id_empresa", "evento", "es_activo" }`.
- **`GET /eventos?id_empresa=<la del token>`:** lista tus suscripciones.
- **Primera suscripción de una empresa y evento:** el motor activa la generación de ese evento en el ERP. Si el ERP no responde, el motor devuelve `503` y no guarda la suscripción, así que reintenta.

## 6. Recibir las entregas

El motor hace `POST` a tu `delivery.url` con `Authorization: Bearer <tu delivery.token>` e `Idempotency-Key`. El contrato completo (body, reintentos, códigos de respuesta e idempotencia) está en [contrato-entregas-v1.md](contrato-entregas-v1.md).

## 7. Errores del motor y qué hacer

| Respuesta del motor | Causa | Qué hacer |
|---|---|---|
| `401 {"message":"Token inválido","motivo":…}` | token vencido, revocado, inválido, sin DPoP o con DPoP incorrecta | pide un token nuevo para esa empresa y reintenta **una vez** con una prueba nueva |
| `401 motivo: "tipo"` | el token no es de tipo sistema | usa un token de sistema interno |
| `403 Sistema no habilitado en el motor` | tu `client_id` no está en la lista blanca del motor | paso 3 |
| `403 Sistema sin registro de entrega` | no hiciste el registro | paso 5.1 |
| `403 La empresa no corresponde al token` | `id_empresa` del body distinta a la del token | usa el token de esa empresa |
| `403 Acceso denegado` | cuenti-auth rechazó el origen | revisa que firmas `https://event-engine.cuenti.co` |
| `429 Demasiadas solicitudes` | límite de ritmo | espera lo que diga `Retry-After` |
| `503 Autenticación no disponible` | cuenti-auth no responde, o hay un problema de configuración del motor | reintenta con espera creciente; si persiste, avisa al administrador del motor |

Las entregas de eventos **no** dependen de cuenti-auth: si cuenti-auth falla, solo se detiene la configuración (`/systems`, `/eventos`).

## 8. Lista de chequeo antes de salir

- [ ] Tengo el `client_id` exacto de la instancia `cta`, no del sandbox.
- [ ] La llave privada está en mi servidor con permisos 600 y está enrolada.
- [ ] El administrador del motor habilitó mi `client_id`.
- [ ] Mi sistema guarda un token por empresa y lo renueva antes de los 10 minutos.
- [ ] Cada petición al motor lleva una prueba DPoP nueva con `htm`, `htu` público sin query y `ath`.
- [ ] Mi endpoint de entrega responde `2xx` al ping y cumple el contrato v1 (idempotencia incluida).
- [ ] Me registré (`POST /systems/register`) y creé mis suscripciones con el token de cada empresa.
- [ ] Ante `401` renuevo el token una vez; ante `429` y `503` respeto `Retry-After` o espero cada vez más.

## Referencias

- Documentación pública de cuenti-auth: https://cuenti.github.io/cuenti-auth-docs/. Las secciones que aplican son «Sistema interno», «Proteger un backend» y «Errores». Incluye ejemplos en Node.js, Go, Java y curl.
- Guía técnica del motor para desarrolladores: [guia-desarrollador.md](guia-desarrollador.md).
