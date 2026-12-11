# Guía del administrador de cuenti-event-engine

> Guía de operación y administración del motor de eventos. Cubre lo que hace quien lo corre en producción y decide quién puede usarlo: clientes de cuenti-auth habilitados, clave de administrador, vínculo de los sistemas con su identidad, secretos, despliegue, colas y respuesta a incidentes.
>
> Fuente de verdad: el código del repositorio. Cada dato de esta guía (rutas, cabeceras, códigos, mensajes, variables, scripts, colecciones, colas y tiempos) se comprobó contra `src/`. Lo que no se pudo comprobar en el código se marca como **no verificado**.

## Índice

- [0. Portada](#0-portada)
- [1. Modelo mental y arquitectura](#1-modelo-mental-y-arquitectura)
- [2. Secretos en pass-manager](#2-secretos-en-pass-manager)
- [3. Configuración](#3-configuración)
- [4. Perímetro y red](#4-perímetro-y-red)
- [5. Autenticación con cuenti-auth y clientes habilitados](#5-autenticación-con-cuenti-auth-y-clientes-habilitados)
- [6. Gestión de sistemas y vínculo con cuenti-auth](#6-gestión-de-sistemas-y-vínculo-con-cuenti-auth)
- [7. Scripts y herramientas](#7-scripts-y-herramientas)
- [8. Operación diaria](#8-operación-diaria)
- [9. Runbooks](#9-runbooks)
- [10. Seguridad](#10-seguridad)
- [11. Troubleshooting](#11-troubleshooting)
- [12. Apéndices](#12-apéndices)
- [Cierre: cómo reportar un incidente](#cierre-cómo-reportar-un-incidente)

---

## 0. Portada

### 0.1 Para quién es

Para la persona que **opera** el motor (lo despliega, lo arranca, lo vigila y lo recupera) y que **administra el acceso** (qué `client_id` de cuenti-auth están habilitados en el motor, cuál es la clave de administrador, con qué identidad se vincula cada sistema existente). Se asume que conocés Linux, MongoDB (`mongosh`), RabbitMQ y nginx. No se asume que recuerdes los detalles internos del motor: esta guía los explica.

Documentos relacionados (para otros públicos):

| Documento | Público | Contenido |
|---|---|---|
| [README.md](../README.md) | Operador / dev del motor (inglés) | Modelo de procesamiento, variables, acceso y cuenti-auth, corte de la autenticación. |
| [docs/guia-desarrollador.md](guia-desarrollador.md) | Dev de un sistema consumidor | Guía completa de integración: autenticación con cuenti-auth, registro, suscripciones (`/eventos`), recepción de entregas y errores. |
| [docs/contrato-entregas-v1.md](contrato-entregas-v1.md) | Dev de un sistema receptor | Contrato de entrega, ping y registro con cuenti-auth. |
| [docs/solicitar-integracion.md](solicitar-integracion.md) | Equipo que quiere integrarse | Cómo solicitar e implementar una integración (cuenti-auth): punto de partida para los equipos nuevos. Pasalo a quien te pida acceso. |

### 0.2 Alcance: qué administra el administrador y qué no

El motor es **autoservicio** para los desarrolladores: cada dev registra su sistema, cambia su URL o su token de entrega y gestiona sus suscripciones **por API**, sin intervención del administrador, siempre que su `client_id` de cuenti-auth esté habilitado. La identidad y los tokens de acceso los maneja cuenti-auth. El administrador gestiona el perímetro, la infraestructura y la lista de `client_id` habilitados.

| Lo gestiona el administrador | Lo gestiona cada dev por API (no el administrador) |
|---|---|
| `client_id` habilitados (`PUT` y `DELETE /admin/auth-clients/<client_id>`). | Alta de su sistema (`POST /systems/register`). |
| Clave de administrador (pass-manager). | URL y token de entrega (`PATCH /systems/me/delivery`). |
| Vínculo de sistemas preexistentes con su `client_id` (`migrate:auth-clients`). | Suscripciones (`POST /eventos`, `PATCH /eventos/estado`, `GET /eventos`). |
| Secretos en pass-manager (MySQL, RabbitMQ, llavero de cifrado, clave admin, llave de backend de cuenti-auth). | Su receptor: responder al contrato v1 e idempotencia. |
| Variables de entorno, despliegue, pm2, nginx, TLS, firewall, `TRUSTED_PROXY_IPS`. | Su token de sistema y su prueba DPoP (los pide a cuenti-auth). |
| Colas de RabbitMQ (`.retry`, `.failed`) y reprocesos. | |
| Revocar o reactivar un sistema (solo en Mongo; no hay endpoint). | |
| Respuesta a incidentes, backups, rotaciones periódicas. | |

No existe ningún endpoint de administración para crear, borrar o revocar sistemas, ni para ver o tocar suscripciones de terceros: esas operaciones, cuando hacen falta, se hacen con los scripts o directamente en Mongo (ver [sección 6](#6-gestión-de-sistemas-y-vínculo-con-cuenti-auth)). La administración por API se limita a los `client_id` habilitados.

### 0.3 Resumen de responsabilidades

| Área | Tarea | Frecuencia | Sección |
|---|---|---|---|
| Acceso | Habilitar o deshabilitar un `client_id` | A demanda | [5](#5-autenticación-con-cuenti-auth-y-clientes-habilitados), [9.3](#93-c-habilitar-o-deshabilitar-un-client_id) |
| Secretos | Rotar la clave de administrador | Periódica / incidente | [9.4](#94-d-rotar-la-clave-de-administrador) |
| Secretos | Rotar el llavero de cifrado | Periódica / incidente | [9.5](#95-e-rotar-el-llavero-de-cifrado) |
| Sistemas | Vincular sistemas preexistentes con su `client_id` | Corte / excepcional | [6.4](#64-vincular-sistemas-existentes-migrateauth-clients) |
| Sistemas | Revocar un sistema comprometido | Incidente | [9.7](#97-g-sistema-comprometido-o-abusivo) |
| Colas | Vigilar y reprocesar `.failed` | Diaria | [8.6](#86-reproceso-de-las-colas-failed) |
| Infraestructura | Desplegar, reiniciar, revertir | A demanda | [9.1](#91-a-puesta-en-producción-y-corte-de-la-autenticación-a-cuenti-auth), [9.13](#913-m-restaurar-tras-un-despliegue-fallido) |
| Infraestructura | Backups de Mongo y del llavero | Diaria / semanal | [8.7](#87-backups) |

### 0.4 Convenciones

| Convención | Significado |
|---|---|
| `https://engine.example.com` | URL pública del motor (detrás de nginx con TLS). Reemplazala por la real. |
| `<ADMIN_KEY>` | Clave de administrador (payload `key` del slug `SLUG_ADMIN_API_KEY`). |
| `<client_id>` | Identificador de un sistema en cuenti-auth. |
| `<PORT>` | Valor de la variable `PORT` (puerto local en el que escucha el motor). |
| `"$MONGODB_URI"` | Cadena de conexión a Mongo (la misma que usa el motor). No la pegues en tickets. |
| `192.0.2.0/24`, `203.0.113.0/24`, `198.51.100.0/24`, `2001:db8::/32` | Rangos de documentación (RFC 5737 / RFC 3849) usados en los ejemplos. |
| `<Q>` | Nombre de la cola principal (`RABBIT_QUEUE_NAME`, por defecto `erp.events.batch`, o `rabbit_queue_name` del secreto de RabbitMQ; ver [1.4](#14-colas-de-rabbitmq)). |

**`pnpm …` frente a `node dist/…`.** Los scripts `migrate:*` de `package.json` usan `tsx` (dependencia de desarrollo). En un host instalado con `pnpm install --prod` no hay `tsx`: usá la forma compilada `node dist/scripts/<nombre>.script.js`, que existe después de `pnpm build`. Ambas formas hacen exactamente lo mismo. Ejecutá siempre los scripts **desde el directorio del proyecto**: leen `.env` del directorio actual.

| `pnpm` (desarrollo / host con devDependencies) | Compilado (host `--prod`) |
|---|---|
| `pnpm migrate:systems <manifest.json> [--skip-ping]` | `node dist/scripts/migrateSystems.script.js <manifest.json> [--skip-ping]` |
| `pnpm migrate:delivery-jobs` | `node dist/scripts/migrateDeliveryJobs.script.js` |
| `pnpm migrate:auth-clients <manifest.json>` | `node dist/scripts/linkAuthClients.script.js <manifest.json>` |
| `pnpm migrate:subscriptions <manifest.json>` | `node dist/scripts/importSubscriptions.script.js <manifest.json>` |

Los mensajes del motor se citan **textualmente**, incluidos los que no llevan tilde (por ejemplo `Keyring invalido`).

---

## 1. Modelo mental y arquitectura

### 1.1 Qué hace el motor en una frase

Lee eventos pendientes de una tabla MySQL, los publica en lotes en RabbitMQ, decide con las suscripciones de MongoDB a qué sistemas destino va cada evento y entrega cada evento a cada sistema con un `POST` (contrato v1), con reintentos y cola de fallidos **por sistema**. Además expone un API HTTP para que los sistemas se registren y gestionen su entrega y sus suscripciones (autenticados por cuenti-auth), y un API de administración para habilitar los `client_id` que pueden usarlo.

### 1.2 Componentes

| Componente | Rol | Qué pasa si falta |
|---|---|---|
| **API Express** (`src/app.ts`, `src/app.factory.ts`) | `/admin/auth-clients`, `/systems/*`, `/eventos`. Escucha en `PORT` en **todas las interfaces** (`app.listen(Env.PORT)` sin host). | — |
| **Loader** (`src/services/messageLoader/`) | Cada `POLL_INTERVAL_MS` lee hasta `BATCH_SIZE` filas de `log_transacciones.cola_eventos_erp` (orden por `id`), publica el lote en `<Q>` con confirmación y solo entonces borra esos `id` en trozos de `DELETE_CHUNK_SIZE`. Se apaga con `RUN_LOADER=false`. | Las filas quedan en MySQL; nada se pierde. |
| **Loader 2** (`src/services/messageLoader/message.loader.ts`) | Igual que el loader pero para el flujo `is_cache`: lee `log_transacciones.cola_eventos_erp2` y publica en `<Q>.erp2`. Se apaga con `RUN_LOADER=false`; su borrado se controla con `LOADER_ERP2_DELETE_PROCESSED`. | Las filas quedan en MySQL. |
| **Consumer principal / router** (`src/services/messageConsumer/`) | Consume `<Q>`, valida cada evento, busca suscripciones activas en Mongo y publica **un job por sistema suscrito** en `<Q>.delivery.<sistema>`. Nunca hace HTTP. Se apaga con `RUN_CONSUMER=false`. | Los lotes esperan en `<Q>`. |
| **Consumer cache** (`src/services/messageConsumer/`) | Consume `<Q>.erp2` y publica un job por **cada sistema `is_cache`** en `<Q>.delivery.<sistema>`, sin comprobar empresa ni suscripciones. Se apaga con `RUN_CONSUMER=false`. | Los lotes esperan en `<Q>.erp2`. |
| **Consumers de entrega + deliverer** (`src/services/orchestrator/deliverer.service.ts`) | Un consumer por sistema de la colección `systems` (cualquier estado). Por cada job: comprueba la suscripción, reclama la entrega en `event_deliveries`, descifra el token, aplica la guarda anti-SSRF y hace el `POST`. | Los jobs esperan en su cola. |
| **MySQL** | Origen de eventos (tabla `log_transacciones.cola_eventos_erp`). Credenciales en el slug `SLUG_DATABASE`. | Arranque abortado; en marcha, el loader reintenta. |
| **MongoDB** | Sistemas, `client_id` habilitados (`auth_clients`), auditoría (`audit_log`), suscripciones, estado de entregas. `MONGODB_URI`. | Ver [9.10](#910-j-mongo-caído). |
| **RabbitMQ** | Colas principal, de entrega, `.retry` y `.failed`. Credenciales en el slug `SLUG_QUEUE_CONNECTOR`. vhost siempre `/`. | Ver [9.11](#911-k-rabbitmq-caído-o-cola-creciendo). |
| **pass-manager** (`src/utils/passManager.client.ts`) | Servicio de secretos: credenciales MySQL y RabbitMQ, llavero de cifrado, clave admin, llave de backend de cuenti-auth. Se accede con `BASE_URL`, `TECHNICAL_TOKEN`, `ENVIRONMENT_CODE`. | Ver [9.9](#99-i-pass-manager-caído-o-permiso-faltante). |
| **nginx** (externo al repo) | Termina TLS, limita el tamaño del body y reenvía al puerto local agregando la IP de origen a `X-Forwarded-For` (`$proxy_add_x_forwarded_for`). | Sin TLS, tokens y pruebas DPoP viajan en claro. |
| **cuenti-auth** (externo) | Servicio de identidad. El motor llama a `GET {CUENTI_AUTH_URL}/validar` en cada petición de `/systems` y `/eventos` ([5.1](#51-cómo-se-autentica-una-llamada-de-un-sistema)). | Las rutas autenticadas responden `503 Autenticación no disponible`. `/health` y `/admin` siguen. |
| **Productor** (externo) | `EVENT_PRODUCER_ENABLE_URL` / `EVENT_PRODUCER_KEY`: la primera suscripción de una empresa+evento pide al productor que genere ese evento. | La primera activación de una empresa+evento responde `503`. |

### 1.3 Colecciones de MongoDB

El motor usa la base de datos de la URI (`client.db()` sin nombre: la base que indique `MONGODB_URI`). Los índices se crean **al conectar** cada proceso (motor y scripts) con `createIndex` (idempotente).

| Colección | Qué guarda | Campos clave | Índices creados por el motor |
|---|---|---|---|
| `systems` | Un documento por sistema destino. | `name`, `status` (`"active"` \| `"revoked"`), `delivery.url` (en claro), `delivery.token` (`{ v, iv, tag, data }`, AES-256-GCM), `auth` (`{ tipo: "sistema", id: "<client_id>" }`; ausente hasta que el sistema se vincula o se registra), `createdAt`, `updatedAt`. | `uniq_system_name` (único, `name`). |
| `auth_clients` | `client_id` de cuenti-auth que pueden usar el motor. | `clientId`, `empresas` (`"todas"` \| `"lista"`), `enabled`, `createdAt`, `updatedAt`. | Único por `clientId`. |
| `audit_log` | Registro de altas y bajas de `client_id` y de vínculos. | `action` (`auth_client.enable`, `auth_client.disable`, `auth_client.link`), `actor` (`admin` o `script`), `data`, `at`. | Ninguno además de `_id`. |
| `event_subscriptions` | Suscripciones empresa + evento + sistema. | `id_empresa` (texto), `evento`, `system`, `es_activo`, `created_at`, `updated_at`. | `uniq_company_event_system` (único, `id_empresa`+`evento`+`system`). |
| `event_deliveries` | Estado de cada entrega (una por evento y sistema). | `_id` = clave de entrega `<ENVIRONMENT_CODE>:erp:<id_empresa>:<id_evento>:<sistema>`, `state` (`pending` \| `processing` \| `sent` \| `skipped`), `attempts`, `updated_at`, `owner`, `lease_until`, `last_error`, `reason`. | Ninguno además de `_id`. Sin TTL: crece indefinidamente. |

Notas importantes:

- La escritura usa `writeConcern { w: 'majority', journal: true, wtimeoutMS: 15000 }`, `serverSelectionTimeoutMS: 10000` y `socketTimeoutMS: 30000`.
- `ENVIRONMENT_CODE` forma parte de la clave de entrega: **no lo cambies** en un entorno en marcha, o un reproceso volvería a enviar eventos ya entregados (las claves nuevas no coincidirían con las guardadas).
- Las colecciones `system_tokens` y `registration_keys` y el campo `passwordHash` de `systems`, si existen de una versión anterior, no se leen y no se borran.
- `name` de un sistema es inmutable en la práctica: se usa en las suscripciones, en el nombre de su cola, en las claves de entrega y como dato autenticado (AAD) del cifrado de su token de entrega.

### 1.4 Colas de RabbitMQ

`<Q>` es `rabbit_queue_name` del payload del slug `SLUG_QUEUE_CONNECTOR` si existe; si no, `RABBIT_QUEUE_NAME` (por defecto `erp.events.batch`). Al arrancar se registra en el log `[RabbitMQ] Cola configurada=<Q>`.

| Cola | Contenido | Quién la consume |
|---|---|---|
| `<Q>` | Lotes del loader: `{ batch_id, published_at, count, events: [{ id, id_empresa, data }] }`. | Router (consumer principal). |
| `<Q>.erp2` | Lotes del loader 2 (flujo `is_cache`), mismo formato que `<Q>`. También existen `<Q>.erp2.retry` y `<Q>.erp2.failed`. | Consumer cache. |
| `<Q>.retry` | Lotes que fallaron, con cabeceras `x-delivery-attempt`, `x-retry-at`, `x-last-error`. | Consumer de reintento: espera hasta `x-retry-at` (como mucho `DELIVERY_RETRY_DELAY_MS`) y los republica en `<Q>`. |
| `<Q>.failed` | Lotes que agotaron `MAX_RETRIES` o fallaron de forma permanente. | Nadie: reproceso manual. |
| `<Q>.delivery.<sistema>` | Jobs de entrega `{ version: 2, event, payload, system }`. Nunca contienen URL ni token. | Consumer de entrega del sistema. |
| `<Q>.delivery.<sistema>.retry` | Jobs de entrega en espera de reintento. | Consumer de reintento del sistema. |
| `<Q>.delivery.<sistema>.failed` | Jobs que agotaron reintentos o tuvieron error permanente. | Nadie: reproceso manual. |

- Todas las colas se declaran `durable: true`, `exclusive: false`, `autoDelete: false`. Si la configuración pide otra cosa, el motor lo fuerza y avisa: `[RabbitMQ] Unsafe queue flags detected. Forcing durable=true, exclusive=false and autoDelete=false.`
- Las publicaciones son persistentes, con confirmación del broker (`confirm: true`), `mandatory: true` y timeout de 30 s.
- Los reintentos **no** usan TTL ni dead-letter de RabbitMQ: el motor republica explícitamente (ver [1.8](#18-reintentos-y-cola-failed)). No hace falta configurar políticas en el broker.
- La cola de entrega de un sistema se crea la primera vez que se publica un job para él o cuando se registra su consumer.

### 1.5 Diagrama de arquitectura

```mermaid
flowchart LR
    subgraph Clientes
        DEV["Sistemas de los devs"]
        ADMIN["Administrador"]
    end
    subgraph Host["Host del motor"]
        NGINX["nginx TLS"]
        API["API Express PORT"]
        LOADER["Loader"]
        ROUTER["Router consumer principal"]
        DELIV["Consumers de entrega y deliverer"]
    end
    MYSQL[("MySQL cola_eventos_erp")]
    MONGO[("MongoDB systems, auth_clients, audit_log, event_subscriptions, event_deliveries")]
    RABBIT[["RabbitMQ colas Q, Q.delivery.sistema, retry, failed"]]
    PASS["pass-manager secretos"]
    CAUTH["cuenti-auth"]
    RECV["Receptores de los sistemas"]
    PROD["Productor de eventos"]

    DEV -->|"HTTPS"| NGINX
    ADMIN -->|"HTTPS /admin/auth-clients"| NGINX
    NGINX -->|"HTTP local + X-Forwarded-For"| API
    API --> MONGO
    API -->|"GET /validar"| CAUTH
    API -->|"ping al registrar"| RECV
    API -->|"primera activación"| PROD
    LOADER -->|"lee y borra"| MYSQL
    LOADER -->|"publica lote"| RABBIT
    RABBIT --> ROUTER
    ROUTER -->|"suscripciones"| MONGO
    ROUTER -->|"un job por sistema"| RABBIT
    RABBIT --> DELIV
    DELIV -->|"sistema, entrega"| MONGO
    DELIV -->|"POST contrato v1"| RECV
    API -.->|"clave admin, llavero"| PASS
    LOADER -.->|"credenciales MySQL"| PASS
    ROUTER -.->|"credenciales RabbitMQ"| PASS
```

### 1.6 Ruta de una petición HTTP por el perímetro

El detalle está en la [sección 4](#4-perímetro-y-red). Resumen:

```mermaid
flowchart TD
    A["Petición"] --> B["cors"]
    B -->|"OPTIONS preflight"| B1["Respuesta CORS"]
    B --> C{"¿/admin/auth-clients?"}
    C -->|"sí"| F["adminAuth: IP, rate limit admin, clave Bearer"]
    F -->|"429 / 503 / 401"| F1["Rechazo"]
    F -->|"ok"| G["Alta, baja o lista de client_id"]
    C -->|"no"| I["express.json"]
    I --> J{"Ruta"}
    J -->|"/systems/register"| K["cuenti-auth: credencial, IP, /validar, client_id habilitado; valida body; registra"]
    J -->|"/systems/me..."| L["cuenti-auth, registro de entrega, handler"]
    J -->|"/eventos"| M["cuenti-auth, registro de entrega, empresa del token, handler"]
    J -->|"otra"| N["404 No encontrado"]
```

### 1.7 Ruta de un evento hasta la entrega

```mermaid
sequenceDiagram
    participant SQL as MySQL
    participant L as Loader
    participant MQ as RabbitMQ Q
    participant R as Router
    participant M as MongoDB
    participant DQ as Q.delivery.sistema
    participant D as Deliverer
    participant RX as Receptor
    L->>SQL: SELECT id, id_empresa, data ORDER BY id LIMIT BATCH_SIZE
    L->>MQ: publica lote con confirmación
    L->>SQL: DELETE de los id publicados
    MQ->>R: lote
    R->>M: suscripciones activas empresa + evento
    R->>DQ: un job por sistema suscrito, con confirmación
    R-->>MQ: ACK del lote tras confirmar todos los jobs
    DQ->>D: job
    D->>M: suscripción activa, claim en event_deliveries
    D->>M: lee el sistema en cada intento, sin caché
    D->>D: descifra token, guarda anti-SSRF
    D->>RX: POST con Authorization, Idempotency-Key, X-Event-Id
    RX-->>D: 2xx
    D->>M: state sent
    D-->>DQ: ACK
```

### 1.8 Reintentos y cola failed

Mismo mecanismo para la cola principal y para cada cola de entrega (`src/libs/rabbitMQ/messageRecovery.service.ts`):

```mermaid
flowchart TD
    A["Mensaje procesado"] --> B{"¿Error?"}
    B -->|"no"| C["ACK"]
    B -->|"sí"| D{"¿Permanente o x-delivery-attempt >= MAX_RETRIES?"}
    D -->|"sí"| E["Publica en cola .failed con cabeceras x-*"]
    D -->|"no"| F["Publica en cola .retry con x-delivery-attempt + 1 y x-retry-at = ahora + DELIVERY_RETRY_DELAY_MS"]
    E --> G["ACK del original"]
    F --> G
    E -->|"la publicación falla"| H["NACK con requeue del original"]
    F -->|"la publicación falla"| H
    F --> I["Consumer de .retry espera hasta x-retry-at"]
    I --> J["Republica en la cola original"]
```

- El primer procesamiento no tiene cabecera (`x-delivery-attempt` = 0). Con `MAX_RETRIES=5` hay **6 procesamientos** (el original + 5 reintentos) antes de `.failed`: unos 5 × `DELIVERY_RETRY_DELAY_MS` = 2,5 minutos más la duración de cada intento (hasta `WEBHOOK_REQUEST_TIMEOUT_MS` por `POST`).
- `x-last-error` guarda el mensaje del error, truncado a 1000 caracteres.
- Error **permanente** en una entrega: respuesta `4xx` distinta de `401`, `403`, `408`, `429` (incluye `3xx`, porque las redirecciones no se siguen), o URL rechazada por la guarda anti-SSRF. Va directo a `.failed` sin gastar reintentos.
- Error **reintentable**: `401`, `403`, `408`, `429`, `5xx`, timeout, red, TLS, fallo de DNS, versión de llave desconocida, entrega ocupada por otro worker (`busy`), errores de Mongo.
- La cabecera `X-Delivery-Attempt` que recibe el receptor es el contador `attempts` de `event_deliveries`, no `x-delivery-attempt` de la cola.

Resultados terminales en `event_deliveries`:

| Resultado | Cuándo | ¿Se reenvía en un reproceso? |
|---|---|---|
| `sent` | El receptor respondió `2xx`. | No (`already_completed`). |
| `skipped` + `reason: "system_not_found"` | El sistema no existe en `systems` en el momento del intento. | No. |
| `skipped` + `reason: "system_revoked"` | El sistema está `revoked` en el momento del intento. | **No, ni siquiera si lo reactivás después.** |
| (sin registro) `skipped:inactive_subscription` | La suscripción no existe o está inactiva cuando se procesa el job. No se escribe en `event_deliveries`. | Sí, si se reprocesa con la suscripción activa. |
| `pending` + `last_error` | Falló el último intento; el job está en `.retry` o en `.failed`. | Sí. |

---

## 2. Secretos en pass-manager

### 2.1 Cómo lee los secretos el motor

`src/utils/passManager.client.ts` crea un cliente de `@secure-pass-manager/consume-sdk` con `BASE_URL`, `TECHNICAL_TOKEN` y `ENVIRONMENT_CODE`, y llama a `consumeSecret({ slug })`. Si la respuesta no es `ok` o no trae `data`, falla con `Invalid pass response`; cualquier error se registra como `Error fetching pass:` seguido del error y se propaga.

El **token técnico** (`TECHNICAL_TOKEN`) debe tener permiso de lectura sobre **todos** los slugs de la tabla siguiente en el entorno `ENVIRONMENT_CODE`. El esquema de permisos de pass-manager no forma parte de este repositorio (**no verificado** cómo se otorgan).

### 2.2 Lista completa de slugs

| Variable con el slug | Slug por defecto | Payload | Cuándo se lee | Si falla |
|---|---|---|---|---|
| `SLUG_DATABASE` | `event` | `{ "host", "port", "user_db", "password", "database" }` (`port` número o texto). | Al cargar el módulo `pool.ts` (antes de que el servidor escuche). | El proceso termina al cargar módulos. |
| `SLUG_QUEUE_CONNECTOR` | `event` | URL completa en `rabbit_url`, `amqp_url`, `connection_string` o `rabbit_connection_string`; **o** `rabbit_host`/`host`, `rabbit_port`/`port`, `rabbit_username`/`username`/`user`, `rabbit_password`/`password`. Opcionales: `rabbit_protocol: "amqps"`, `rabbit_use_ssl`/`rabbit_ssl: true` (puerto `5671` también implica `amqps`), `rabbit_queue_name`, `rabbit_queue_prefetch`, `rabbit_queue_durable`, `rabbit_queue_exclusive`, `rabbit_queue_auto_delete`. | Al cargar el módulo `rabbitMQ.ts`. | El proceso termina al cargar módulos. Sin credenciales completas: `[RabbitMQ] Faltan credenciales en el payload (host, port, username, password o URL completa).` |
| `SLUG_FIELD_ENCRYPTION` | `event-engine-field-encryption` | Llavero (ver [2.3](#23-el-llavero-de-cifrado)). | En `verifyConnections` al arrancar; con caché; recarga ante versión desconocida. | Arranque abortado. |
| `SLUG_ADMIN_API_KEY` | `event-engine-admin-key` | `{ "key": "<clave>" }` | En la **primera** petición a `/admin/auth-clients…` (perezoso). | `/admin/*` responde `503`; el resto del API sigue. |
| `SLUG_CUENTI_BACKEND_KEY` | `event-engine-cuenti-backend-key` | `{ "key": "cab_..." }` (la llave de backend que entrega la plataforma). **Solo se lee si `CUENTI_BACKEND_KEY` está vacía** en el entorno. | En la primera llamada a `/validar`; con caché y recarga tras un rechazo de cuenti-auth ([5.1](#51-cómo-se-autentica-una-llamada-de-un-sistema)). | Las rutas `/systems` y `/eventos` responden `503 Autenticación no disponible`; `/admin` y `/health` siguen. |

Detalles que conviene saber:

- **`SLUG_DATABASE` y `SLUG_QUEUE_CONNECTOR` tienen el mismo slug por defecto (`event`).** Si los dos apuntan al mismo secreto, usá los campos con prefijo `rabbit_*` para RabbitMQ: el resolvedor de RabbitMQ busca primero `rabbit_host`, `rabbit_port`, `rabbit_username`, `rabbit_password` y solo después `host`, `port`, `username`/`user`, `password`, que coinciden con los de MySQL.
- El **vhost** de RabbitMQ es siempre `/`: el motor ignora `rabbit_vhost` y la ruta de una URL completa.
- **pass-manager entrega valores reales solo a IP en su allowlist.** El servidor de producción está en la allowlist. Desde cualquier otra IP (un portátil, otro servidor) pass-manager responde con valores **MOCK** y no da error: la auditoría de pass-manager registra `Client IP not in real allowlist`. Si el motor arranca "bien" pero falla con MySQL, RabbitMQ o la llave de backend con credenciales que no existen, comprobá primero desde qué IP sale.
- En el log de arranque aparecen el host, puerto, base y usuario de MySQL y el destino y usuario de RabbitMQ; **nunca** las contraseñas.

### 2.3 El llavero de cifrado

El token de entrega de cada sistema se guarda cifrado con AES-256-GCM (IV aleatorio de 12 bytes, tag de 16 bytes, AAD = nombre del sistema). El llavero tiene una versión actual (`current`) con la que se cifra y una o más llaves por versión con las que se descifra.

**Formato recomendado (plano)** — pass-manager solo guarda campos clave-valor de texto:

```json
{
  "current": "2",
  "key_1": "<base64 de 32 bytes>",
  "key_2": "<base64 de 32 bytes>"
}
```

**Formato anidado (aceptado)**, con `keys` como objeto o como texto JSON:

```json
{ "current": 1, "keys": { "1": "<base64 de 32 bytes>" } }
```

```json
{ "current": "1", "keys": "{\"1\":\"<base64 de 32 bytes>\"}" }
```

Reglas (`parseKeyring` en `src/services/systems/fieldCipher.service.ts`):

| Regla | Detalle |
|---|---|
| `current` | Entero positivo, como número o como texto de solo dígitos (se ignoran espacios alrededor). |
| Versiones | Enteros positivos escritos sin ceros a la izquierda: `key_1` vale, `key_01` y `key_0` no. |
| Llaves | Base64 **estándar** (`A-Z a-z 0-9 + /` con `=` final opcional). Base64url (`-`, `_`) o espacios internos se rechazan. Deben decodificar a exactamente 32 bytes. |
| Formas | `keys` **o** campos `key_<versión>`, nunca los dos en el mismo payload. |
| Validación | Se validan **todas** las llaves del payload, no solo la actual: una llave vieja mal formada también aborta el arranque. |

Mensajes de error del llavero (abortan el arranque con `[App] Arranque abortado por fallo de conexión:` y salida con código `1`):

| Mensaje exacto | Causa |
|---|---|
| `Keyring invalido: se esperaba un objeto` | El payload no es un objeto. |
| `Keyring invalido: "current" debe ser un entero positivo` | Falta `current`, es `0`, negativo, decimal o texto con letras. |
| `Keyring invalido: use "keys" o campos "key_<version>", no ambos` | Mezcla de formas. |
| `Keyring invalido: "keys" no es un JSON valido (longitud N, llaves abiertas A cerradas B, comillas dobles C, comillas simples D, comillas tipograficas E, barras invertidas F, corchetes G)` | `keys` es texto pero no JSON válido. Los recuentos ayudan a diagnosticar sin revelar la llave: comillas simples o tipográficas (`‘’“”`, típicas de copiar desde un editor de texto), llaves desbalanceadas, barras invertidas de más. |
| `Keyring invalido: falta "keys"` | `keys` existe pero no es un objeto (por ejemplo, un array o un JSON que no es objeto). |
| `Keyring invalido: falta "keys" o campos "key_<version>"` | No hay ninguna llave. |
| `Keyring invalido: el campo "<campo>" no tiene una version valida` | Por ejemplo `key_01`, `key_0`, `key_a`, `keys.x`. |
| `Keyring invalido: la llave <v> no es base64` | La llave no es texto base64 estándar. |
| `Keyring invalido: la llave <v> debe tener 32 bytes` | La llave decodifica a otra longitud (por ejemplo, generada con `openssl rand -base64 16` o `-hex 32`). |
| `Keyring invalido: "current" (<n>) no tiene llave` | `current` apunta a una versión que no está en el payload. |

Errores del llavero en marcha (no abortan; afectan entregas o cambios de entrega):

| Mensaje | Causa | Efecto |
|---|---|---|
| `Llave desconocida para la version <v>` | Un documento de `systems` está cifrado con una versión que el proceso no tiene. | El motor relee el llavero (como mucho una vez cada 30 s por proceso) y reintenta. Si la versión ya no existe en pass-manager, la entrega se reintenta hasta `.failed`. |
| `Campo cifrado invalido` | El `tag` guardado no mide 16 bytes (documento editado a mano o corrupto). | Entrega fallida (reintentable hasta `.failed`). |
| `No se pudo descifrar el campo de "<sistema>" con la llave v<N>` (la causa original, `Unsupported state or unable to authenticate data`, queda en `cause`) | La llave de esa versión no es la que cifró el documento, o se cambió el `name` o los campos cifrados. | Igual que el anterior. |

### 2.4 Generar valores

```bash
# Clave de administrador y cada llave del llavero (32 bytes en base64 estándar)
openssl rand -base64 32
```

`openssl rand -base64 32` produce 44 caracteres terminados en `=`, que es exactamente lo que valida el motor. No uses `-hex` ni base64url.

### 2.5 Rotación del llavero sin reinicio

1. En pass-manager, **agregá** `key_<N+1>` con una llave nueva.
2. Cambiá `current` a `"<N+1>"`.
3. **No borres** las llaves anteriores.

Qué pasa en los procesos en marcha:

- Cada proceso tiene el llavero en caché. Sigue **cifrando** con el `current` viejo (que sigue existiendo) hasta que reinicia o hasta que relee el llavero.
- Cuando un proceso encuentra un documento cifrado con una versión que no conoce (por ejemplo, uno que cifró `migrate:systems` o un proceso ya reiniciado con la versión nueva), relee pass-manager (`fresh`), como mucho una vez cada 30 s por proceso, y reintenta. Desde ese momento también cifra con la versión nueva.
- Los documentos ya cifrados **no se recifran solos**: un documento pasa a la versión nueva solo cuando se cambia su entrega (`PATCH /systems/me/delivery` o `migrate:systems`). Por eso las llaves viejas tienen que quedarse mientras algún documento las use:

```javascript
// mongosh: documentos por versión de llave
db.systems.aggregate([{ $group: { _id: '$delivery.token.v', sistemas: { $sum: 1 } } }])
```

Un reinicio escalonado después de rotar es opcional y sirve para que todos los procesos cifren con la versión nueva desde ya. El runbook completo está en [9.5](#95-e-rotar-el-llavero-de-cifrado).

### 2.6 Rotación de la clave de administrador

La clave se lee una vez y queda en caché **toda la vida del proceso**. Un fallo de lectura (slug inexistente, sin permiso, payload sin `key` o con `key` vacía) se recuerda **30 s**: durante ese tiempo `/admin/*` responde `503` sin volver a consultar pass-manager. Rotarla exige **reiniciar** todas las instancias (runbook en [9.4](#94-d-rotar-la-clave-de-administrador)).

### 2.7 Qué pasa si se pierde cada secreto

| Secreto perdido o inválido | Efecto | Recuperación |
|---|---|---|
| `TECHNICAL_TOKEN` | No se puede leer ningún secreto: el proceso no arranca. | Nuevo token técnico con permisos sobre todos los slugs. |
| Credenciales MySQL | No arranca. | Corregir el slug `SLUG_DATABASE`. |
| Credenciales RabbitMQ | No arranca. | Corregir el slug `SLUG_QUEUE_CONNECTOR`. |
| Clave de administrador | `/admin/*` responde `503`; el resto funciona. | Crear una nueva y reiniciar. |
| Llave de backend de cuenti-auth | Todas las rutas `/systems` y `/eventos` responden `503 Autenticación no disponible`; las entregas y `/admin` siguen. | Pedir a la plataforma una llave nueva. Si está en `CUENTI_BACKEND_KEY` (`.env`): editar el `.env` y `pm2 restart cuenti-event-engine-new`. Si está en pass-manager: guardarla en el slug; el motor la relee solo tras el siguiente rechazo (mínimo 30 s entre recargas), sin reiniciar. |
| **Llavero de cifrado** (todas las versiones) | Ningún token de entrega se puede descifrar: **todas** las entregas fallan hasta `.failed`. El arranque también falla si no hay llavero válido. | Crear un llavero nuevo con una **versión nueva** (por ejemplo `current: "10"`, `key_10`) para no confundir versiones, y volver a cargar cada token de entrega: cada dev con `PATCH /systems/me/delivery` **enviando `token`** (si solo envía `url`, el motor intenta descifrar el viejo y falla), o el administrador con `migrate:systems` y un manifiesto con los tokens. Luego reprocesar `.failed`. |
| Una versión vieja del llavero | Fallan las entregas de los sistemas cifrados con esa versión. | Restaurar esa llave en el payload, o recargar esos tokens como en la fila anterior. |

### 2.8 LOCAL_SECRETS_FILE (solo pruebas locales)

`LOCAL_SECRETS_FILE` apunta a un JSON `{ "<slug>": { ...payload } }` que responde **todos** los slugs sin pasar por pass-manager.

- Un slug que falta en el archivo es un error (`LOCAL_SECRETS_FILE no tiene el slug "<slug>"`), nunca un salto a pass-manager.
- Con `NODE_ENV=production` se rechaza: `LOCAL_SECRETS_FILE no se permite con NODE_ENV=production`. pm2 con `--env production` fija `NODE_ENV=production` (ver [8.2](#82-pm2)).
- El archivo se lee una vez por proceso.
- Recordá que la guarda anti-SSRF rechaza siempre loopback y las direcciones del propio host: una simulación local con receptores en `localhost` no funciona.

```json
{
  "event": { "host": "127.0.0.1", "port": 3306, "user_db": "<usuario>", "password": "<contraseña>", "database": "<base>", "rabbit_url": "amqp://<usuario>:<contraseña>@127.0.0.1:5672" },
  "event-engine-field-encryption": { "current": "1", "key_1": "<base64 de 32 bytes>" },
  "event-engine-admin-key": { "key": "<clave local>" }
}
```

---

## 3. Configuración

### 3.1 Cómo se carga

- `src/bootstrap.ts` y `src/const/env.const.ts` cargan `.env` desde el **directorio actual** (`process.cwd()`). Si no lo encuentra: `[Bootstrap] No se pudo cargar .env desde cwd. PM2 debe usar cwd apuntando al proyecto.` Las variables del entorno del proceso tienen prioridad sobre `.env`.
- Todo se valida con `src/schemas/env.schema.ts` (zod). Si **cualquier** variable es inválida, el proceso termina al cargar con `Invalid environment variables`, **sin indicar cuál**: revisá los valores contra la tabla siguiente.
- Booleanos: `true`/`1` y `false`/`0`. Cualquier otro texto (por ejemplo `yes`) invalida el entorno.
- Enteros "positivos" no admiten `0`. Las variables de una lista (`*_ORIGINS`, `DELIVERY_ALLOWED_HOSTS`) se separan por comas y se recortan.
- Variables desconocidas se ignoran (por eso las retiradas no rompen nada, ver [3.3](#33-variables-retiradas)).

### 3.2 Tabla completa de variables

**Servidor y proceso**

| Variable | Tipo | Default | Efecto | Cuándo tocarla |
|---|---|---|---|---|
| `PORT` | entero > 0 | **obligatoria** | Puerto HTTP, en todas las interfaces. | Siempre definida; que nginx apunte a él y el firewall lo cierre al exterior. |
| `NODE_ENV` | texto | (fuera del schema) | En el código del motor solo afecta a `LOCAL_SECRETS_FILE` (prohibido con `production`) y al log de arranque. | La fija pm2 (`production` por defecto; `--env development` para desarrollo). Con `production` son obligatorias `TECHNICAL_TOKEN`, `BASE_URL`, `ENVIRONMENT_CODE`, `CUENTI_AUTH_URL` y `CUENTI_AUTH_PUBLIC_ORIGIN`: si falta alguna, el proceso aborta al arrancar con `Faltan variables obligatorias con NODE_ENV=production: …`. |
| `RUN_LOADER` | booleano | `true` | Arranca el loader MySQL → RabbitMQ. | `false` para drenar una versión o en instancias que no deban leer MySQL. |
| `RUN_CONSUMER` | booleano | `true` | Arranca el router y los consumers de entrega. | `false` en instancias solo-API. |
| `ENVIRONMENT_CODE` | texto | `DEV` (solo fuera de producción; obligatoria con `NODE_ENV=production`) | Entorno de pass-manager **y** parte de la clave de entrega (`<ENVIRONMENT_CODE>:erp:…`). | Una vez, al instalar. No cambiarlo en un entorno con entregas. |

**pass-manager**

| Variable | Tipo | Default | Efecto |
|---|---|---|---|
| `BASE_URL` | texto | valor fijo en el schema (no se reproduce aquí; obligatoria con `NODE_ENV=production`) | URL del API de pass-manager. Definila siempre explícitamente. |
| `TECHNICAL_TOKEN` | texto | vacío (obligatoria con `NODE_ENV=production`) | Token técnico del motor. **Definilo siempre**. |
| `SLUG_DATABASE` | texto | `event` | Slug de MySQL. |
| `SLUG_QUEUE_CONNECTOR` | texto | `event` | Slug de RabbitMQ. |
| `SLUG_FIELD_ENCRYPTION` | texto | `event-engine-field-encryption` | Slug del llavero. |
| `SLUG_ADMIN_API_KEY` | texto | `event-engine-admin-key` | Slug de la clave de administrador. |
| `LOCAL_SECRETS_FILE` | ruta | vacío | Reemplaza pass-manager (solo local; prohibido con `NODE_ENV=production`). |

**Bases de datos y loader**

| Variable | Tipo | Default | Efecto |
|---|---|---|---|
| `MONGODB_URI` | texto | vacío | URI de Mongo. Vacía: `[Mongo] MONGODB_URI no está configurada.` y el arranque se aborta. |
| `BATCH_SIZE` | entero > 0 | `300` | Filas por lote del loader. |
| `POLL_INTERVAL_MS` | entero > 0 | `2000` | Pausa entre ciclos del loader. |
| `LOADER_ERP2_DELETE_PROCESSED` | `true`/`false` (`1`/`0`) | `true` | Igual que `LOADER_DELETE_PROCESSED`, pero para `cola_eventos_erp2` (flujo `is_cache`, [8.11](#811-flujo-is_cache-cola_eventos_erp2)). Producción: `true` (solo este motor lee esa tabla). Con `false` el cursor arranca en el `id` máximo en cada inicio, se saltan las filas que llegan con el motor apagado y la tabla crece. |
| `DELETE_CHUNK_SIZE` | entero > 0 | `75` | IDs por `DELETE` en MySQL. |
| `DELETE_PAUSE_MS` | entero > 0 | `100` | Pausa tras cada `DELETE`. |
| `LOADER_DELETE_PROCESSED` | `true`/`false` (`1`/`0`) | `true` | `true`: el loader borra de `cola_eventos_erp` lo que publicó (comportamiento normal). `false`: **solo lee**, sin borrar, para convivir con otro motor que sí borra ([8.10](#810-convivencia-con-otro-motor-migración)). |

**RabbitMQ y procesamiento**

| Variable | Tipo | Default | Efecto |
|---|---|---|---|
| `RABBIT_QUEUE_NAME` | texto | `erp.events.batch` | Cola principal `<Q>` (salvo que el secreto traiga `rabbit_queue_name`). |
| `RABBIT_QUEUE_PREFETCH` | entero > 0 | `1` | Prefetch del canal (salvo `rabbit_queue_prefetch` en el secreto). |
| `RABBIT_QUEUE_DURABLE` | booleano | `true` | Cualquier valor inseguro se fuerza a `true` con aviso. |
| `RABBIT_QUEUE_EXCLUSIVE` | booleano | `false` | Se fuerza a `false`. |
| `RABBIT_QUEUE_AUTO_DELETE` | booleano | `false` | Se fuerza a `false`. |
| `MAX_WORKERS` | entero > 0 | `4` | Eventos de un lote procesados en paralelo por el router. |
| `MAX_RETRIES` | entero ≥ 0 | `5` | Reintentos antes de `.failed`. `0` = todo fallo va directo a `.failed`. |
| `DELIVERY_RETRY_DELAY_MS` | entero > 0 | `30000` | Espera de un mensaje en `.retry`. |

**Entregas**

| Variable | Tipo | Default | Efecto |
|---|---|---|---|
| `WEBHOOK_REQUEST_TIMEOUT_MS` | entero > 0 | `20000` | Timeout de cada `POST` de entrega y de cada ping (registro, cambio de entrega, `migrate:systems`). |
| `DELIVERY_LEASE_MS` | entero > 0 | `120000` | Lease del claim en `event_deliveries`; se renueva cada `DELIVERY_LEASE_MS / 3` durante el envío. |
| `DELIVERY_ALLOWED_HOSTS` | lista | vacío | Si no está vacía, solo esos nombres de host (coincidencia exacta, sin puerto, sin distinguir mayúsculas) valen como URL de entrega. Vacía = cualquiera que pase la guarda anti-SSRF. |
| `SYSTEMS_REFRESH_MS` | entero > 0 | `30000` | Cada cuánto se vuelve a listar `systems` para registrar consumers de sistemas nuevos. |

**Identidad (cuenti-auth) y límites**

| Variable | Tipo | Default | Efecto |
|---|---|---|---|
| `CUENTI_AUTH_URL` | URL http(s) | vacío (**obligatoria** con `NODE_ENV=production`) | URL base de cuenti-auth, sin barra final. Producción: `https://cta.cuenti.co/cuenti-auth`. Vacía fuera de producción: las rutas autenticadas responden `503` y el arranque avisa. |
| `CUENTI_AUTH_PUBLIC_ORIGIN` | origen http(s), `https://host[:puerto]` | vacío (**obligatoria** con `NODE_ENV=production`) | Origen público del motor, sin ruta. Va en `X-Cuenti-Url` y tiene que coincidir con el origen que usan los clientes. Producción: `https://event-engine.cuenti.co`. |
| `CUENTI_BACKEND_KEY` | texto, empieza por `cab_` | vacío | Llave de backend de cuenti-auth en el entorno (`.env`, nunca en git). Si está definida, **gana** sobre pass-manager. Con ella, rotar la llave exige `pm2 restart`. Un valor que no empiece por `cab_` aborta el arranque. Es un secreto: no la registres. |
| `SLUG_CUENTI_BACKEND_KEY` | texto | `event-engine-cuenti-backend-key` | Solo se usa si `CUENTI_BACKEND_KEY` está vacía: slug de pass-manager con la llave de backend `{ "key": "cab_..." }`. Con pass-manager, la llave se recarga tras el primer rechazo de cuenti-auth (mínimo 30 s entre recargas), sin reiniciar. |
| `CUENTI_AUTH_TIMEOUT_MS` | entero > 0 | `5000` | Timeout de cada llamada a cuenti-auth. |
| `AUTH_RATE_LIMIT_PER_HOUR` | entero > 0 | `30` | Límite por IP y hora de intentos fallidos de clave en `/admin` (ver [4.8](#48-límites-de-frecuencia)). |

**Proxy y CORS**

| Variable | Tipo | Default | Efecto |
|---|---|---|---|
| `TRUSTED_PROXY_IPS` | lista de IP y rangos CIDR | vacío | Proxies de confianza, separados por coma: IPs exactas y rangos CIDR (IPv4 o IPv6). Una entrada inválida aborta el arranque. Producción: `127.0.0.1,::1` más los rangos publicados por Cloudflare ([4.3](#43-cómo-se-resuelve-la-ip-del-cliente)). Si el socket está en la lista, la IP del cliente sale de `X-Forwarded-For` (de derecha a izquierda, saltando solo proxies de la lista); si no, es la IP del socket. `X-Real-IP` se ignora (ver [4.3](#43-cómo-se-resuelve-la-ip-del-cliente)). Se registra al arrancar: `[EventConfig] trustedProxies=<n>`. |
| `CORS_ALLOWED_ORIGINS` | lista | vacío | Orígenes CORS permitidos. |
| `TRUSTED_ORIGINS` | lista | `http://localhost:5174` | Orígenes CORS si `CORS_ALLOWED_ORIGINS` está vacía. |

**Productor**

| Variable | Tipo | Default | Efecto |
|---|---|---|---|
| `EVENT_PRODUCER_ENABLE_URL` | texto | vacío | Endpoint de activación. Vacía: la primera activación de una empresa+evento falla (`503` al dev). |
| `EVENT_PRODUCER_KEY` | texto | vacío | Clave fija (cabecera `clave`). Vacía: mismo efecto que la URL vacía (el productor se considera no configurado). Es un secreto: no la registres. |
| `EVENT_PRODUCER_TIMEOUT_MS` | entero > 0 | `20000` | Timeout de la llamada al productor. |

### 3.3 Variables retiradas

| Variable retirada | Qué la reemplaza |
|---|---|
| `FAILSAFE_API_KEY`, `FAILSAFE_SESION_API_KEY` | Los sistemas `failsafe` y `failsafe_sesion` se autentican con cuenti-auth sobre `/eventos`. Las rutas `/failsafe/*` no existen (responden `404`). |
| `EVENT_CONFIG_ALLOWED_IPS`, `EVENT_CONFIG_BLOCKED_IPS` | Nada: el motor no filtra por IP. |
| `ADMIN_ALLOWED_IPS`, `IP_RULES_CACHE_MS`, `IP_RULES_MIN_PREFIX_V4`, `IP_RULES_MIN_PREFIX_V6` | Nada (se eliminaron junto con el filtro de IP global y `/admin/ips`). |
| `REGISTRATION_KEY_TTL_MS`, `ACCESS_TOKEN_GRACE_MS` | Nada: el motor ya no emite llaves de registro ni tokens de acceso. La identidad la da cuenti-auth. |
| `EVENT_CONFIG_TRUST_PROXY_HOPS` | `TRUSTED_PROXY_IPS` (IPs o rangos CIDR), con regla estricta ([4.3](#43-cómo-se-resuelve-la-ip-del-cliente)). |

El motor ignora estas variables si siguen en el entorno. Quitalas igual del despliegue para no confundir. Conservá una copia de sus valores para un rollback a la versión anterior (ver [9.13](#913-m-restaurar-tras-un-despliegue-fallido)). Las colecciones `system_tokens` y `registration_keys` y el campo `passwordHash` ya no se leen, pero no se borran.

### 3.4 Validaciones del schema que conviene recordar

| Validación | Consecuencia |
|---|---|
| `MAX_RETRIES ≥ 0` | Admite `0`. |
| `CUENTI_AUTH_URL`, `CUENTI_AUTH_PUBLIC_ORIGIN` | Vacías fuera de producción; con `NODE_ENV=production` el proceso aborta si faltan (`Faltan variables obligatorias con NODE_ENV=production: …`). La URL debe ser http(s) válida y el origen no puede llevar ruta. |
| Resto de enteros `> 0` | `0` invalida el entorno (por ejemplo `DELETE_PAUSE_MS=0`). |
| `PORT` sin default | Sin `PORT` el proceso no arranca. |

---

## 4. Perímetro y red

### 4.1 Orden exacto de middlewares y por qué

Definido en `createApp` (`src/app.factory.ts`). El orden es una propiedad de seguridad:

| # | Middleware | Aplica a | Por qué en este lugar |
|---|---|---|---|
| 1 | El proceso termina al arrancar con `Invalid environment variables`. | Una variable no cumple el schema (booleano `yes`, entero `0`, `PORT` ausente, `AUTH_RATE_LIMIT_PER_HOUR=0`, `CUENTI_AUTH_PUBLIC_ORIGIN` con ruta). | Compará `.env` con [3.2](#32-tabla-completa-de-variables). | Corregí el valor y reiniciá. |
| 2 | `/health` y `/ready` | `GET /health`, `GET /ready` | Sin credenciales y sin leer body: el monitoreo llega aunque falle todo lo demás. |
| 3 | Router de administración (`adminAuth` + handler) | `GET`, `PUT` y `DELETE /admin/auth-clients…` | Va **antes** de `express.json()` y lleva su propio parser de body (límite 1 kB). Exige la clave de administrador. |
| 4 | `express.json()` | Resto | Límite por defecto de Express: 100 KB. JSON roto: `400 {"message":"Body inválido"}`; demasiado grande: `413 {"message":"Body demasiado grande"}`. |
| 5 | `/systems` | `register` (cuenti-auth), `me` y `me/delivery` (cuenti-auth + registro de entrega) | — |
| 6 | `/eventos` | `GET /eventos`, `POST /eventos`, `PATCH /eventos/estado` (cuenti-auth + registro de entrega) | — |
| 7 | 404 | Resto | `404 {"message":"No encontrado"}` |
| 8 | Manejador de errores | Errores no atrapados | `500 {"message":"Error interno"}` y en el log `app: error inesperado (<NombreDelError>)`. |

Consecuencias prácticas:

- `/admin` solo tiene las tres rutas de `auth-clients`. Cualquier otra ruta o método bajo `/admin` termina en `404 {"message":"No encontrado"}`, sin pedir la clave.
- No hay filtro de IP por red: ninguna ruta responde `403 IP no autorizada`. El control de acceso es cuenti-auth (token de sistema y DPoP) más la lista de `client_id` habilitados del motor. El servicio **puede quedar accesible desde internet**; hace falta TLS delante ([4.4](#44-configuración-recomendada-de-nginx)).
- Express solo parsea `Content-Type: application/json`. Sin esa cabecera el body queda vacío y la validación responde `400 {"message":"Body inválido"}`.

### 4.2 Control de acceso por ruta

| Ruta | Autenticación | Límite de frecuencia |
|---|---|---|
| `GET /admin/auth-clients`, `PUT` y `DELETE /admin/auth-clients/<client_id>` | Clave de administrador | Contador admin (solo fallos de clave) |
| `OPTIONS` (preflight) a cualquier ruta | — (lo responde `cors`) | — |
| `GET /health`, `GET /ready` | Ninguna | No |
| `POST /systems/register` | cuenti-auth (token de sistema + DPoP) y `client_id` habilitado | El de cuenti-auth (`429`) |
| `GET /systems/me`, `PATCH /systems/me/delivery` | Igual, más registro de entrega activo | El de cuenti-auth |
| `GET /eventos`, `POST /eventos`, `PATCH /eventos/estado` | Igual, más registro de entrega activo y empresa del body igual a la del token | El de cuenti-auth |
| Cualquier otra ruta (incluidas `/failsafe/*` y `/admin/<otra>`) | — | — (`404`) |

El detalle de los controles de `/systems` y `/eventos` (credencial aceptada, llamada a `/validar`, mapeo de respuestas) está en la [sección 5](#5-autenticación-con-cuenti-auth-y-clientes-habilitados).

### 4.3 Cómo se resuelve la IP del cliente

Función `resolveClientIp` (`src/services/eventConfig/ipAccess.guard.ts`). Una sola función resuelve la IP y se usa en dos sitios: la cabecera `X-Cuenti-Ip-Cliente` que el motor manda a cuenti-auth en cada validación, y el límite de intentos de `/admin`. **Es estricta**: si no puede determinar la IP, las rutas autenticadas responden `503 Autenticación no disponible`, incluida `/admin`.

Reglas:

1. Se toma la IP del socket (`req.socket.remoteAddress`), normalizada: sin corchetes y con el prefijo `::ffff:` quitado cuando lo sigue una IPv4 punteada (`::ffff:203.0.113.7` pasa a `203.0.113.7`).
2. Si la IP del socket **no** está en `TRUSTED_PROXY_IPS`, esa es la IP del cliente y se ignoran todas las cabeceras. Con `TRUSTED_PROXY_IPS` vacía vale siempre esta regla.
3. Si está en la lista, se recorre `X-Forwarded-For` **de derecha a izquierda**, saltando solo las entradas que coinciden con `TRUSTED_PROXY_IPS` (una IP exacta o un rango CIDR). La primera que no coincide es el cliente, y tiene que ser una IP válida. Como el recorrido se detiene en el primer salto no confiable, lo que un cliente falsifique a la **izquierda** de esa entrada se ignora.
4. Si no se puede determinar (cabecera vacía, todas las entradas son proxies, valor inválido o sin IP de socket), el resultado es "indeterminada" y la ruta responde `503`.
5. `X-Real-IP` se ignora.

`TRUSTED_PROXY_IPS` acepta IPs exactas y rangos CIDR (IPv4 e IPv6), separados por coma. Una entrada inválida aborta el arranque (`TRUSTED_PROXY_IPS solo admite IPs o rangos CIDR separados por coma`). **Cada proxy de confianza tiene que agregar** a `X-Forwarded-For` la dirección de la que recibió la petición (en nginx, `$proxy_add_x_forwarded_for`). Si un proxy sobrescribe la cabecera con `$remote_addr`, se pierde el salto anterior y el motor ve al proxy anterior como cliente.

**Escenarios:**

| # | Topología | Socket visto | `TRUSTED_PROXY_IPS` | `X-Forwarded-For` | IP resuelta | ¿Correcto? |
|---|---|---|---|---|---|---|
| 1 | nginx en el mismo host, sin nada delante, `proxy_pass http://127.0.0.1:<PORT>`, `X-Forwarded-For $proxy_add_x_forwarded_for` | `127.0.0.1` | `127.0.0.1` | `203.0.113.7` | `203.0.113.7` | Sí. |
| 2 | Igual que 1, y el cliente manda un `X-Forwarded-For` falso (`198.51.100.9`) | `127.0.0.1` | `127.0.0.1` | `198.51.100.9, 203.0.113.7` | `203.0.113.7` | Sí: nginx agrega la IP real a la derecha y el recorrido se detiene en ella; lo falso queda a la izquierda y se ignora. |
| 3 | **Producción:** cliente, Cloudflare, nginx en el mismo host (`$proxy_add_x_forwarded_for`), motor | `127.0.0.1` | `127.0.0.1,::1` y los rangos de Cloudflare | `203.0.113.7, 173.245.48.5` | `203.0.113.7` | Sí. La IP de Cloudflare (`173.245.48.5`, ejemplo) está en un rango de confianza y se salta; la siguiente es el cliente. |
| 4 | Puerto del motor expuesto a Internet, conexión directa | IP pública del atacante | cualquiera | cualquiera | IP del socket | Sí: el socket no es proxy de confianza, las cabeceras se ignoran. |
| 5 | nginx en **otro host** (`192.0.2.5`), lista vacía | `192.0.2.5` | vacía | `203.0.113.7` | `192.0.2.5` | **No**: todos los clientes parecen `192.0.2.5` y comparten el límite. Agregá `192.0.2.5` a la lista. |
| 6 | nginx en otro host, lista con `192.0.2.5`, firewall que solo deja pasar a nginx | `192.0.2.5` | `192.0.2.5` | `203.0.113.7` | `203.0.113.7` | Sí. |
| 7 | Proxy de confianza que manda `X-Forwarded-For` vacío | `127.0.0.1` | `127.0.0.1` | vacía | indeterminada | `503` en las rutas autenticadas: corregí el proxy. |
| 8 | CDN delante de nginx, sin configurar la IP real en nginx | `127.0.0.1` | `127.0.0.1` | IP del CDN | la IP del CDN | **No**: los clientes del mismo nodo comparten el límite. Ver la nota de [4.4](#44-configuración-recomendada-de-nginx). |

| 9 | nginx **sobrescribe** `X-Forwarded-For` con `$remote_addr` detrás de Cloudflare (mal) | `127.0.0.1` | `127.0.0.1,::1` y los rangos de Cloudflare | `173.245.48.5` | indeterminada | **No**: solo queda la IP de Cloudflare, que es de confianza; todo se resuelve como `503`. Usá `$proxy_add_x_forwarded_for`. |

**Producción:** `TRUSTED_PROXY_IPS` = `127.0.0.1,::1` más los rangos que publica Cloudflare (`https://www.cloudflare.com/ips-v4` y `https://www.cloudflare.com/ips-v6`). Cloudflare cambia sus rangos de vez en cuando: revisalos de forma periódica y actualizá la variable (con `pm2 restart`). Si falta un rango, las peticiones que llegan por ese nodo se resuelven con la IP de Cloudflare como cliente (comparten el límite de `/admin` y cuenti-auth recibe una IP equivocada).

Regla de oro: **cada proxy de confianza agrega al `X-Forwarded-For` (nunca sobrescribe), `TRUSTED_PROXY_IPS` lista exactamente esos proxies (IPs o rangos CIDR) y el puerto del motor está cerrado al exterior.**

### 4.4 Configuración recomendada de nginx

Configuración sencilla y general: TLS en nginx, `proxy_pass` a `127.0.0.1:<PORT>`, la cabecera de IP agregada con `$proxy_add_x_forwarded_for` y el body acotado. En producción nginx escucha en el puerto 80 (sitio `cuenti-event-engine-v2`, `proxy_pass http://127.0.0.1:3008`) y el TLS lo termina Cloudflare; el resto es igual. El límite de `/admin` lo aplica el propio motor ([4.8](#48-límites-de-frecuencia)); nginx no necesita los suyos.

```nginx
# /etc/nginx/conf.d/event-engine.conf — ejemplo; ajustá nombres, rutas y puerto
server {
    listen 80;
    listen [::]:80;
    server_name engine.example.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl;
    listen [::]:443 ssl;
    http2 on;
    server_name engine.example.com;

    # Cualquier certificado válido (aquí, el layout de certbot).
    ssl_certificate     /etc/letsencrypt/live/engine.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/engine.example.com/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;

    # El motor rechaza bodies > 100 KB con 413; 1 MB en nginx es margen suficiente.
    client_max_body_size 1m;

    location / {
        proxy_pass http://127.0.0.1:<PORT>;
        proxy_http_version 1.1;
        proxy_set_header Host $http_host;

        # AGREGAR siempre, nunca sobrescribir: el motor recorre esta cabecera de derecha a izquierda
        # cuando el socket es un proxy de TRUSTED_PROXY_IPS y se queda con el primer salto no confiable.
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # register y PATCH /systems/me/delivery hacen un ping de hasta WEBHOOK_REQUEST_TIMEOUT_MS (20 s)
        # más la resolución DNS; cada llamada autenticada consulta a cuenti-auth (CUENTI_AUTH_TIMEOUT_MS);
        # la primera activación llama al productor (hasta 20 s).
        proxy_read_timeout 60s;
    }
}
```

Puntos clave:

| Directiva | Por qué |
|---|---|
| `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for` | Agrega la IP de la que nginx recibió la petición al final de la cabecera. Lo que el cliente falsifique queda a la izquierda y el motor lo ignora, porque el recorrido se detiene en el primer salto no confiable. Con `$remote_addr` se perdería el salto anterior (por ejemplo, el cliente detrás de Cloudflare). |
| `proxy_pass http://127.0.0.1:<PORT>` | El socket del motor es `127.0.0.1`, que debe estar en `TRUSTED_PROXY_IPS`. Si nginx usa `::1`, agregalo también. |
| `client_max_body_size 1m` | El motor solo acepta 100 KB; cortar antes ahorra recursos. |
| `proxy_read_timeout 60s` | Mayor que el ping (20 s), la llamada a cuenti-auth y la llamada al productor (20 s). |
| TLS | El token de sistema, la prueba DPoP y la clave de administrador viajan en cada petición. |
| `Host` | `CUENTI_AUTH_PUBLIC_ORIGIN` es el origen que valida cuenti-auth; tiene que coincidir con el que usan los clientes (`https://host[:puerto]`). |

**Si hay un proxy o CDN delante de nginx (por ejemplo Cloudflare):** no hace falta el módulo `realip` de nginx. Cloudflare agrega la IP del cliente a `X-Forwarded-For`, nginx agrega la IP de Cloudflare y el motor resuelve la IP real si `TRUSTED_PROXY_IPS` incluye `127.0.0.1,::1` y los rangos de Cloudflare ([4.3](#43-cómo-se-resuelve-la-ip-del-cliente), escenario 3). Los rangos los publica el proveedor (`https://www.cloudflare.com/ips-v4` y `/ips-v6`) y pueden cambiar. Conviene además aceptar conexiones al origen solo desde esos rangos ([4.5](#45-puertos-y-firewall)).

La sintaxis exacta (`http2 on;` requiere nginx ≥ 1.25.1; en versiones anteriores usá `listen 443 ssl http2;`) depende de tu versión de nginx (**no verificado** contra el servidor real). Probá con `nginx -t` antes de recargar.

### 4.5 Puertos y firewall

- El motor escucha en `PORT` en **todas las interfaces**. El puerto **no debe** ser accesible desde fuera del host (o desde fuera del host de nginx, si está en otro). Con `TRUSTED_PROXY_IPS` correcta, quien llegue directo al puerto no puede falsificar su IP (las cabeceras se ignoran), pero se saltaría TLS.
- Ejemplo con `ufw` (ajustá a tu firewall; `<PORT>` queda cerrado porque no hay regla que lo permita):

```bash
sudo ufw default deny incoming
sudo ufw allow 22/tcp
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw deny <PORT>/tcp
sudo ufw status verbose
```

- Si hay un proxy o CDN delante (nota de [4.4](#44-configuración-recomendada-de-nginx)), abrí 80 y 443 solo a los rangos de ese proveedor: quien llegue directo al origen se salta sus protecciones.

- Comprobación desde **otro** host:

```bash
nc -vz -w 3 <ip-pública-del-motor> <PORT>   # debe fallar (timeout o refused)
```

- Salida: el motor necesita salir hacia pass-manager, MySQL, MongoDB, RabbitMQ, el productor, **cuenti-auth** (`CUENTI_AUTH_URL`) y **los receptores de los sistemas** (que pueden estar en rangos privados).

### 4.6 CORS

- Orígenes: `CORS_ALLOWED_ORIGINS`, o `TRUSTED_ORIGINS` si la primera está vacía. Cabeceras permitidas: `Content-Type`, `Authorization`, `X-Autorizacion-Sistema-Interno`, `DPoP`. Métodos: `GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `OPTIONS`. `credentials: true`; el preflight responde `200`.
- Como `cors` va primero, el preflight `OPTIONS` se responde antes de cualquier control. No es una fuga: el preflight no ejecuta lógica ni lee datos; la petición real sí exige credenciales.
- CORS solo afecta a navegadores. Las integraciones servidor a servidor (lo habitual) no dependen de él.

### 4.7 Pruebas locales con localhost

- Desde el propio host, `curl http://127.0.0.1:<PORT>/…` se ve como `127.0.0.1`, y `curl http://localhost:<PORT>/…` puede verse como `::1` según cómo resuelva `localhost`. Sin esas IPs en `TRUSTED_PROXY_IPS`, esa es la IP del cliente.
- Para pruebas locales usá una base Mongo local, un cuenti-auth de pruebas (`CUENTI_AUTH_URL`) y `PUT /admin/auth-clients/<client_id>` del motor local.
- La IP resuelta afecta al límite de `/admin` y a lo que cuenti-auth recibe como IP del cliente.

### 4.8 Límites de frecuencia

El motor tiene **un** limitador propio: el de `/admin`. `src/app.ts` crea una instancia de `createRateLimiter` con `max = AUTH_RATE_LIMIT_PER_HOUR` y ventana de 1 h (`3 600 000 ms`):

| Limitador | Qué cuenta | Respuesta al superar | Clave |
|---|---|---|---|
| Admin | Solo los intentos **fallidos** de clave en `/admin/auth-clients…` (cabecera ausente, mal formada o clave errónea). | `429 {"message":"Demasiados intentos fallidos"}`, **incluso con la clave correcta**. | IP resuelta |

Comportamiento exacto:

- Ventana **fija** por IP: empieza con el primer intento contado y dura una hora; al terminar, el contador vuelve a cero. Un acierto no reinicia el contador.
- Con el valor por defecto (`30`): la IP puede acumular 30 fallos de clave; a partir de ahí toda petición a `/admin` desde esa IP recibe `429` hasta que vence la ventana.
- El contador se consulta **antes** de leer la clave de pass-manager y otra vez después. Si la IP no se puede determinar, `/admin` responde `503 Autenticación no disponible` antes de todo.
- En memoria y **por proceso**: se pierde al reiniciar, y con N instancias el límite efectivo es N × `AUTH_RATE_LIMIT_PER_HOUR` (si el balanceo reparte).
- `/systems` y `/eventos` no tienen límite en el motor: los limita cuenti-auth y el motor reenvía el `429` con el mismo `Retry-After`.

### 4.9 Pruebas de verificación del perímetro

Hacelas tras cada cambio de nginx, firewall o `TRUSTED_PROXY_IPS`:

```bash
BASE=https://engine.example.com

# 1. Sin credencial → 401 (el motor responde; no hay filtro de IP)
curl -s -i "$BASE/eventos"
# Esperado: 401 {"message":"Token inválido","motivo":"sin_credencial"}

# 2. Con un token falso pero sin prueba DPoP → 401 sin llamar a cuenti-auth
curl -s -i "$BASE/eventos" -H 'X-Autorizacion-Sistema-Interno: x'
# Esperado: 401 {"message":"Token inválido","motivo":"dpop"}

# 3. Preflight CORS
curl -s -i -X OPTIONS "$BASE/eventos" \
  -H 'Origin: https://app.example.com' \
  -H 'Access-Control-Request-Method: POST'

# 4. /admin sin clave
curl -s -i "$BASE/admin/auth-clients"
# Esperado: 401 {"message":"Clave de administrador inválida"}   (cuenta 1 fallo para tu IP)

# 5. La IP no se puede falsificar: repetí el paso 4 más de AUTH_RATE_LIMIT_PER_HOUR veces,
#    cambiando en cada llamada -H 'X-Forwarded-For: 198.51.100.<n>', y confirmá que igual
#    terminás en 429. Si no, algún proxy no agrega su salto a la cabecera o la lista TRUSTED_PROXY_IPS está mal (ver 4.3).

# 6. Puerto del motor cerrado desde fuera
nc -vz -w 3 <ip-pública-del-motor> <PORT>
# Esperado: fallo de conexión
```

Cada fallo de clave consume intentos de tu IP: no repitas la prueba en bucle, y hacé la del paso 5 antes de poner el motor en producción.

### 4.10 Riesgos conocidos del perímetro

| Riesgo | Detalle | Mitigación |
|---|---|---|
| Bloqueo del administrador por IP compartida | Quien comparta la IP resuelta del administrador (NAT de oficina, o todos si `TRUSTED_PROXY_IPS` está mal y todo se resuelve como el proxy) puede gastar los 30 fallos y dejarlo con `429` durante una hora. | Administrá desde una IP propia; verificá la resolución de IP tras cada cambio del proxy; reinicio como último recurso ([9.8](#98-h-lockout-del-administrador-por-rate-limit)). |
| IP mal resuelta | Con un proxy que no agrega su salto a `X-Forwarded-For` (o lo sobrescribe), o una lista `TRUSTED_PROXY_IPS` incorrecta, el límite de `/admin` se evade o se atribuye a otro, y cuenti-auth recibe una IP equivocada. | Agregar con `$proxy_add_x_forwarded_for`; prueba del paso 5 de [4.9](#49-pruebas-de-verificación-del-perímetro). |
| IP indeterminada | Si el proxy manda `X-Forwarded-For` vacío o inválido, todas las rutas autenticadas responden `503`. | Corregir el proxy; revisar `TRUSTED_PROXY_IPS`. |
| DNS rebinding en URLs de entrega | La guarda comprueba las IP resueltas pero la conexión no se fija a ellas: queda una ventana pequeña. | Riesgo residual aceptado; `DELIVERY_ALLOWED_HOSTS` si querés cerrar la lista de hosts. |
| Servicio accesible desde internet | No hay filtro de red: cualquiera puede llegar a las rutas, que exigen un token de sistema válido de cuenti-auth con DPoP y un `client_id` habilitado, y a `/admin`, que exige la clave. | Decisión aceptada. Los controles son cuenti-auth (con su propio límite de frecuencia), la lista de `client_id` habilitados, la clave de administrador con límite de intentos y la guarda anti-SSRF. Usá TLS en nginx; para cortar un sistema, deshabilitá su `client_id` ([5.4](#54-deshabilitar-un-client_id)). |

---

## 5. Autenticación con cuenti-auth y clientes habilitados

La identidad la maneja **cuenti-auth**. El motor no emite ni guarda credenciales de los sistemas. Cada llamada a `/systems` y `/eventos` pasa por dos controles:

1. cuenti-auth valida el token de sistema y la prueba DPoP, y devuelve el `client_id` y la empresa.
2. La lista del motor (`auth_clients`) tiene que contener ese `client_id` y estar habilitado. Si no: `403 Sistema no habilitado en el motor`.

Para `/eventos` y `/systems/me*`, además el `client_id` debe tener un registro de entrega (`POST /systems/register`); si no, `403 Sistema sin registro de entrega`.

### 5.1 Cómo se autentica una llamada de un sistema

**Credencial aceptada.** Una sola de estas formas, siempre con la cabecera `DPoP`:

- `X-Autorizacion-Sistema-Interno: <token>` y `DPoP: <prueba>`, o
- `Authorization: DPoP <token>` y `DPoP: <prueba>`.

Se rechaza **sin llamar a cuenti-auth**:

| Condición | Respuesta |
|---|---|
| Las dos formas a la vez | `401 { message: "Credencial ambigua", motivo: "ambigua" }` |
| Sin credencial, `Authorization` con otro esquema (`Bearer`, ...) o `X-Cuenti-Integracion` | `401 { message: "Token inválido", motivo: "sin_credencial" }` |
| Falta la cabecera `DPoP` | `401 { message: "Token inválido", motivo: "dpop" }` |
| No se puede determinar la IP del cliente ([4.3](#43-cómo-se-resuelve-la-ip-del-cliente)) | `503 { message: "Autenticación no disponible" }` |

Solo se acepta el tipo de credencial `sistema`. Los tokens de usuario, integración, caja, etc. responden `401` con `motivo: "tipo"`.

**Cómo llama el motor a `/validar`.** `GET {CUENTI_AUTH_URL}/validar` con estas cabeceras:

| Cabecera | Valor |
|---|---|
| `X-Cuenti-Backend` | La llave de backend `cab_...`: `CUENTI_BACKEND_KEY` del entorno o, si está vacía, pass-manager (slug `SLUG_CUENTI_BACKEND_KEY`, payload `{ "key": "cab_..." }`). |
| `X-Cuenti-Url` | `CUENTI_AUTH_PUBLIC_ORIGIN` más la ruta de la petición (sin query ni fragmento). |
| `X-Cuenti-Metodo` | El método de la petición, en mayúsculas. |
| `X-Cuenti-Ip-Cliente` | La IP estricta del cliente ([4.3](#43-cómo-se-resuelve-la-ip-del-cliente)). |
| `X-Autorizacion-Sistema-Interno` o `Authorization`, y `DPoP` | Reenviadas tal como llegaron. |

Las respuestas de `/validar` **nunca se guardan en caché** (las pruebas DPoP son de un solo uso), no se siguen redirecciones y ante la duda el motor niega el acceso.

| cuenti-auth responde | El motor responde |
|---|---|
| `200`, válido, tipo `sistema`, con sistema y empresa | La petición sigue con esa identidad. |
| `200`, válido pero frenado (`frenada`) | `429` con `Retry-After`. |
| `200`, válido pero de otro tipo | `401 { message: "Token inválido", motivo: "tipo" }` |
| `200` mal formado | `503 Autenticación no disponible` (queda en el log). |
| `401 { motivo }` | `401 { message: "Token inválido", motivo }`. Un `motivo` que no cumple `^[a-z_]{1,40}$` (o falta) pasa a `"invalida"`. |
| `403` con `motivo` `csrf` u `origen_no_permitido` | `403 { message: "Acceso denegado", motivo }` |
| `403 backend_no_autorizado` u otro `403` | `503 Autenticación no disponible` y un error en el log: el problema es la llave de backend del motor, no el que llama. |
| `429` | `429 { message: "Demasiadas solicitudes" }` con el mismo `Retry-After`. |
| `400`, `5xx`, redirecciones, timeout (`CUENTI_AUTH_TIMEOUT_MS`), error de red o cuerpo que no es JSON | `503 Autenticación no disponible` |

Los tokens, las pruebas DPoP, las cabeceras de autorización y la llave de backend nunca se registran en el log.

**Regla de la empresa.** La empresa sale de cuenti-auth, nunca del que llama. En `POST /eventos` y `PATCH /eventos/estado`, el `id_empresa` del body (como texto) tiene que ser igual a la empresa del token; si no, `403 La empresa no corresponde al token` y no se aplica nada. `GET /eventos?id_empresa=X` con una `X` distinta también da `403`; sin `id_empresa` lista las suscripciones del sistema en todas las empresas. No hay excepciones: un sistema que atiende varias empresas usa un token de cada una.

Cada cambio de suscripción escribe una línea de auditoría en el log (`audit: "subscription.set"` con `client_id`, `system`, `id_empresa`, `evento`, `es_activo`, `status`).

**Llave de backend.** La plataforma la entrega al motor (`cab_...`). Hay dos sitios donde puede estar, con esta prioridad:

1. `CUENTI_BACKEND_KEY` en el `.env` (modo 600, nunca en git). Si está definida, **gana**. Rotarla exige editar el `.env` y `pm2 restart`.
2. Si `CUENTI_BACKEND_KEY` está vacía, pass-manager bajo `SLUG_CUENTI_BACKEND_KEY` con `{ "key": "cab_..." }`. Está en caché; tras un rechazo de cuenti-auth (`403 backend_no_autorizado`) se descarta y la siguiente petición la relee (con un mínimo de 30 s entre relecturas; una lectura fallida se recuerda 30 s). Una llave rotada o revocada se toma sola después del primer rechazo, sin reiniciar.

Mientras la llave sea rechazada, las rutas autenticadas responden `503` y queda un error en el log.

> **Troubleshooting (pass-manager con valores MOCK).** pass-manager solo entrega secretos reales a las IP de su allowlist; el servidor de producción lo está. Desde otra IP devuelve valores MOCK sin error, y la auditoría de pass-manager dice `Client IP not in real allowlist`. Síntoma típico: `403 backend_no_autorizado` (llave falsa) o fallos de MySQL o RabbitMQ al probar desde un portátil. Con `CUENTI_BACKEND_KEY` en el `.env` el motor no depende de pass-manager para esta llave.

### 5.2 Clave de administrador

`/admin/auth-clients` se autentica con `Authorization: Bearer <ADMIN_KEY>`. El esquema `Bearer` no distingue mayúsculas y tolera varios espacios. La comparación es en tiempo constante (SHA-256 de ambos lados y `timingSafeEqual`) y la clave nunca se registra. La clave vive en pass-manager, slug `SLUG_ADMIN_API_KEY`, con payload `{ "key": "<clave>" }` (generala con `openssl rand -base64 32`).

| Situación | Código | Body exacto |
|---|---|---|
| No se puede determinar la IP del cliente | `503` | `{"message":"Autenticación no disponible"}` |
| IP con `AUTH_RATE_LIMIT_PER_HOUR` fallos (30 por defecto) en la ventana actual | `429` | `{"message":"Demasiados intentos fallidos"}` |
| No se pudo leer la clave (slug inexistente, sin permiso, sin `key`, `key` vacía o pass-manager caído; el fallo se recuerda 30 s) | `503` | `{"message":"Autenticación no disponible"}` |
| Sin cabecera, sin `Bearer`, o clave distinta | `401` | `{"message":"Clave de administrador inválida"}` (cuenta un fallo) |
| Clave correcta | — | Pasa al handler. |

El orden de los controles es: IP → límite → lectura de la clave → límite otra vez → comparación. Un `503` no cuenta como fallo. La clave queda en caché durante toda la vida del proceso: tras rotarla en pass-manager hay que reiniciar el motor.

### 5.3 Habilitar un client_id: PUT /admin/auth-clients/<client_id>

> Los equipos que piden acceso deben seguir primero [solicitar-integracion.md](solicitar-integracion.md): ahí se explica qué tienen que pedir a la plataforma y qué `client_id` te tienen que entregar.

La colección `auth_clients` lista los `client_id` de cuenti-auth que pueden usar el motor: `{ clientId, empresas: "todas" | "lista", enabled, createdAt, updatedAt }`. `empresas` guarda el alcance que la plataforma le dio a ese cliente en cuenti-auth (`todas` = todas las empresas, `lista` = una lista explícita); el motor solo comprueba la empresa de cada token, como en la regla de [5.1](#51-cómo-se-autentica-una-llamada-de-un-sistema).

`client_id` tiene que cumplir `^[A-Za-z0-9._-]{1,100}$`.

| Método y ruta | Body | Resultado |
|---|---|---|
| `PUT /admin/auth-clients/<client_id>` | `{ "empresas": "todas" \| "lista" }` (nada más) | Crea o rehabilita: `200 { client_id, empresas, enabled: true }`. |

```bash
curl -X PUT https://engine.example.com/admin/auth-clients/<client_id> \
  -H "Authorization: Bearer $ADMIN_KEY" -H "Content-Type: application/json" \
  -d '{ "empresas": "lista" }'
```

Errores: `400 {"message":"client_id inválido"}`, `400 {"message":"Cuerpo inválido: se espera { empresas: \"todas\" | \"lista\" }"}`, `503 {"message":"No se pudo completar la operación sobre auth_clients"}`, más los de [5.2](#52-clave-de-administrador). El body de `/admin` está limitado a 1 kB.

### 5.4 Deshabilitar un client_id

| Método y ruta | Body | Resultado |
|---|---|---|
| `DELETE /admin/auth-clients/<client_id>` | ninguno | Deshabilita (el registro se conserva): `204`. `404 {"message":"client_id no encontrado"}` si no existe. |

Efecto inmediato: las llamadas de ese `client_id` responden `403 Sistema no habilitado en el motor`. Sus colas, suscripciones y entregas no se tocan: los eventos siguen en cola y se entregan al receptor. Para detener también las entregas, ver [6.6](#66-estados-del-sistema-revocar-y-reactivar). Un `PUT` posterior lo habilita otra vez.

### 5.5 Listar y auditar

| Método y ruta | Resultado |
|---|---|
| `GET /admin/auth-clients` | `200 { clients: [{ client_id, empresas, enabled, created_at, updated_at }] }` |

Cada alta y baja queda en la colección `audit_log` (`{ action: "auth_client.enable" \| "auth_client.disable", actor: "admin", data, at }`), igual que cada vínculo hecho por `migrate:auth-clients` (`action: "auth_client.link"`, `actor: "script"`).

```javascript
db.audit_log.find({ action: /^auth_client\./ }).sort({ at: -1 }).limit(20)
```

### 5.6 Procedimiento: atender la solicitud de un dev

0. Si el equipo es nuevo, mandale [solicitar-integracion.md](solicitar-integracion.md): describe los pasos que le tocan a él.
1. **Verificá la identidad** del solicitante por un canal conocido (ticket del equipo, correo corporativo).
2. **La plataforma registra el sistema en cuenti-auth** (tipo *sistema*) y entrega el `client_id` al dev y al administrador. El motor no participa de este paso.
3. **Habilitá el `client_id`** con `PUT /admin/auth-clients/<client_id>` ([5.3](#53-habilitar-un-client_id-put-adminauth-clientsclient_id)). Elegí `empresas` según lo que la plataforma le dio.
4. Si usás `DELIVERY_ALLOWED_HOSTS`, agregá el host del receptor y reiniciá (si no, el registro devuelve `422`).
5. **Pedile al dev** que registre su sistema con `POST /systems/register` (ver el contrato) y confirmá en Mongo que `systems` tiene el sistema nuevo.

Para cortar a un sistema: `DELETE /admin/auth-clients/<client_id>` ([5.4](#54-deshabilitar-un-client_id)).

### 5.7 Ejemplo curl

```bash
BASE=https://engine.example.com
read -rs ADMIN_KEY   # pegá la clave; no queda en el historial

curl -s -i -X PUT "$BASE/admin/auth-clients/<client_id>" \
  -H "Authorization: Bearer $ADMIN_KEY" -H 'Content-Type: application/json' \
  -d '{ "empresas": "lista" }'
# 200 {"client_id":"<client_id>","empresas":"lista","enabled":true}

curl -s "$BASE/admin/auth-clients" -H "Authorization: Bearer $ADMIN_KEY" | jq .

curl -s -i -X DELETE "$BASE/admin/auth-clients/<client_id>" -H "Authorization: Bearer $ADMIN_KEY"
# 204

unset ADMIN_KEY
```

---

## 6. Gestión de sistemas y vínculo con cuenti-auth

### 6.1 Qué hace y qué no hace el API

| Operación | ¿Hay endpoint? | Cómo se hace |
|---|---|---|
| Habilitar un `client_id` de cuenti-auth en el motor | Sí, de administración: `PUT /admin/auth-clients/<client_id>` | El administrador ([5.3](#53-habilitar-un-client_id-put-adminauth-clientsclient_id)). |
| Cortar el acceso de un `client_id` | Sí: `DELETE /admin/auth-clients/<client_id>` | El administrador ([5.4](#54-deshabilitar-un-client_id)). |
| Crear un sistema | Sí, autoservicio: `POST /systems/register` (token de sistema y DPoP; el `client_id` debe estar habilitado) | El dev. El admin puede cargar o corregir sistemas con `migrate:systems`. |
| Cambiar URL o token de entrega | Sí: `PATCH /systems/me/delivery` | El dev. Ping previo; solo guarda si el receptor responde `2xx`. |
| Ver su sistema | Sí: `GET /systems/me` | Nombre, estado, `client_id` y origen de la URL. |
| Vincular un sistema existente con su `client_id` | No | Admin: `migrate:auth-clients` ([6.4](#64-vincular-sistemas-existentes-migrateauth-clients)). |
| **Revocar / reactivar** un sistema | No | Admin, en Mongo ([6.6](#66-estados-del-sistema-revocar-y-reactivar)). |
| **Borrar** un sistema | No | Desaconsejado ([6.10](#610-eliminar-un-sistema)). |
| Renombrar un sistema | No | Imposible en la práctica ([6.2](#62-nombres-de-sistema)). |
| Ver suscripciones de otro sistema | No | Admin, en Mongo. |

Un `client_id` tiene como máximo un sistema registrado, y el motor rechaza vincular un sistema que ya tiene otra identidad.

### 6.2 Nombres de sistema

- Patrón: `^[a-z0-9_-]{3,50}$` (minúsculas, dígitos, `_` y `-`, de 3 a 50 caracteres).
- Únicos (`uniq_system_name`) y por orden de llegada: un nombre ya ocupado responde `409 {"message":"El nombre ya está en uso"}` (revela que existe; es intencional).
- **Inmutables**: el nombre está en las suscripciones (`event_subscriptions.system`), en el nombre de sus colas (`<Q>.delivery.<nombre>`), en las claves de entrega y en el AAD del cifrado del token de entrega. Si cambiás `name` a mano, su token de entrega deja de descifrarse, sus suscripciones quedan huérfanas y sus jobs van a otra cola.
- El descubrimiento de consumers ignora (con aviso `[DeliveryConsumers] WARN invalid system name skipped: …`) documentos con nombres que no cumplen el patrón.

### 6.3 Cargar o corregir sistemas: migrate:systems

Herramienta de la fase 1 para cargar sistemas desde el host del motor (un sistema cargado así queda sin `auth` hasta vincularlo con `migrate:auth-clients`, [6.4](#64-vincular-sistemas-existentes-migrateauth-clients), o hasta que su dueño lo registre). Útil para corregir URL o token de entrega de un sistema cuando el dev no puede hacerlo.

Manifiesto (array JSON no vacío):

```json
[
  { "name": "mobile", "url": "https://mobile.example.com/hooks/events", "token": "<token de entrega>", "status": "active" },
  { "name": "integrador", "url": "http://192.0.2.15:8080/eventos", "token": "<token de entrega>" }
]
```

| Campo | Regla |
|---|---|
| `name` | Patrón de [6.2](#62-nombres-de-sistema); sin repetir dentro del manifiesto. |
| `url` | `http:` o `https:`. |
| `token` | Texto no vacío (es el token **de entrega** que el motor envía al receptor). |
| `status` | `"active"` o `"revoked"`. **Si se omite vale `"active"`.** |

Comportamiento:

1. Valida **todo** el manifiesto antes de escribir.
2. Salvo `--skip-ping`, hace un ping (`X-Delivery-Type: ping`, body `{}`) a cada URL con su token, en paralelo, con `WEBHOOK_REQUEST_TIMEOUT_MS`. Si alguno no responde `2xx`, no escribe nada: `Ping failed for: <nombre> (<origen> responded <código>), …` o `… (Request to <origen> failed (<ErrorName>))`.
3. Hace upsert por `name`, uno por uno: fija `status`, `delivery.url`, `delivery.token` (cifrado con el `current` del llavero, leído fresco al iniciar el script) y `updatedAt`; `createdAt` solo al insertar. **No toca `auth`** (el vínculo con cuenti-auth).
4. Imprime `Applied systems: <nombre>, <nombre>`.

Advertencias:

- **Reactiva sistemas revocados** si el manifiesto omite `status`. Al corregir un sistema revocado, poné `"status": "revoked"` explícito.
- **No aplica la guarda anti-SSRF** ni `DELIVERY_ALLOWED_HOSTS` (solo el ping). Una URL a loopback o a una interfaz del host se cargará, pero cada entrega fallará de forma permanente (`.failed`). Revisá las URLs antes (ver [9.1](#91-a-puesta-en-producción-y-corte-de-la-autenticación-a-cuenti-auth), prerrequisito 5).
- Las banderas desconocidas se **ignoran** (solo se reconoce `--skip-ping`; el primer argumento que no empieza con `--` es el manifiesto).
- Las escrituras no son transaccionales: si Mongo falla a mitad, quedan aplicadas las anteriores. Es idempotente: volvé a ejecutarlo.
- El manifiesto contiene tokens en claro: crealo con permisos `600`, fuera del repositorio, y borralo (`shred -u`) al terminar. Si el JSON está mal formado, el error de `JSON.parse` de Node puede citar un fragmento del archivo: no compartas esa salida.

Errores de validación (exactos; `#<i>` empieza en `0`):

| Mensaje | Causa |
|---|---|
| `Usage: pnpm migrate:systems <manifest.json> [--skip-ping]` | Falta el archivo. |
| `Manifest must be a non-empty array` | No es un array o está vacío. |
| `Manifest entry #<i>: must be an object` | Entrada que no es objeto. |
| `Manifest entry #<i>: invalid name` | Nombre fuera del patrón. |
| `Manifest entry #<i>: duplicate name <nombre>` | Nombre repetido. |
| `Manifest entry #<i> (<nombre>): invalid url` | URL no interpretable. |
| `Manifest entry #<i> (<nombre>): url must be http or https` | Otro protocolo. |
| `Manifest entry #<i> (<nombre>): empty token` | Token vacío o no texto. |
| `Manifest entry #<i> (<nombre>): invalid status` | `status` distinto de `active`/`revoked`. |

Código de salida: `0` si aplicó todo; `1` ante cualquier error.

### 6.4 Vincular sistemas existentes: migrate:auth-clients

Para sistemas que ya existen en `systems` (por ejemplo, cargados con `migrate:systems`) y todavía no tienen un `client_id` de cuenti-auth. Se ejecuta **en el host del motor**, con el proyecto compilado (`pnpm build`) y `MONGODB_URI` definida. En el servidor de producción `tsx` no está instalado: usá la forma compilada (`node dist/scripts/linkAuthClients.script.js <manifiesto.json>`). `pnpm migrate:auth-clients` es la forma de desarrollo.

```bash
pnpm migrate:auth-clients <manifest.json>
# compilado: node dist/scripts/linkAuthClients.script.js <manifest.json>
```

Manifiesto (array JSON no vacío):

```json
[
  { "name": "mobile", "client_id": "<client_id>", "empresas": "lista" },
  { "name": "integrador", "client_id": "<client_id>", "empresas": "todas" }
]
```

| Campo | Regla |
|---|---|
| `name` | Patrón de [6.2](#62-nombres-de-sistema); único dentro del manifiesto; el sistema tiene que existir en `systems`. |
| `client_id` | `^[A-Za-z0-9._-]{1,100}$`; único dentro del manifiesto; no puede pertenecer ya a otro sistema. |
| `empresas` | `"todas"` o `"lista"`. Es el alcance que la plataforma le dio en cuenti-auth. |

Comportamiento:

1. Valida **todo** el manifiesto antes de escribir. Si hay algún error no escribe nada, imprime `Manifest rejected, nothing written:` con la lista de errores y sale con código `1`.
2. Para cada entrada fija `systems.auth = { tipo: "sistema", id: <client_id> }`, habilita el `client_id` en `auth_clients` y escribe en `audit_log` (`auth_client.link`, actor `script`). **No toca `delivery`.**
3. Imprime `Linked systems: <nombre>, <nombre>`.
4. Se puede repetir sin riesgo. Un sistema ya vinculado a otro `client_id` se rechaza (`System "<nombre>" is already linked to sistema "<id>"`).

Errores de validación (`#<i>` empieza en `0`):

| Mensaje | Causa |
|---|---|
| `Usage: pnpm migrate:auth-clients <manifest.json>` | Falta el archivo. |
| `Manifest must be a non-empty array` | No es un array o está vacío. |
| `Entry #<i>: must be an object` | Entrada que no es objeto. |
| `Entry #<i>: invalid name` / `duplicate name "<nombre>"` | Nombre fuera del patrón o repetido. |
| `Entry #<i>: invalid client_id` / `duplicate client_id "<id>"` | `client_id` inválido o repetido. |
| `Entry #<i>: empresas must be "todas" or "lista"` | Alcance inválido. |
| `System "<nombre>" does not exist` | El sistema no está en `systems`. |
| `System "<nombre>" is already linked to <tipo> "<id>"` | Ya tiene otra identidad. |
| `client_id "<id>" is already linked to system "<nombre>"` | El `client_id` ya es de otro sistema. |

Ejecutalo antes del despliegue o justo después: mientras un sistema no esté vinculado, sus llamadas a `/eventos` responden `403 Sistema sin registro de entrega`.

### 6.5 Alta autoservicio: qué ve el administrador

Nada, salvo que mire Mongo: el registro no notifica ni registra en el log el éxito. Para ver altas recientes:

```javascript
db.systems.find(
  {},
  { _id: 0, name: 1, status: 1, 'delivery.url': 1, auth: 1, createdAt: 1 }
).sort({ createdAt: -1 }).limit(20)
```

`auth.id` es el `client_id` de cuenti-auth del sistema.

### 6.6 Estados del sistema: revocar y reactivar

`status` vale `"active"` o `"revoked"`. Solo se cambia en Mongo (o con `migrate:systems`).

**Revocar:**

```javascript
db.systems.updateOne(
  { name: 'mi-sistema' },
  { $set: { status: 'revoked', updatedAt: new Date() } }
)
// Esperado: matchedCount: 1 y modifiedCount: 1 en el resultado
```

**Reactivar:**

```javascript
db.systems.updateOne(
  { name: 'mi-sistema' },
  { $set: { status: 'active', updatedAt: new Date() } }
)
```

Efectos de la revocación (inmediatos: el estado se lee de Mongo en cada petición y en cada intento de entrega, sin caché):

| Ámbito | Efecto |
|---|---|
| `/systems/me*` y `/eventos` | `403 {"message":"Sistema revocado"}`. El `client_id` sigue habilitado en `auth_clients`. |
| `POST /systems/register` con ese nombre | `409 El nombre ya está en uso`. Con ese `client_id`: `409 Este sistema ya tiene registro de entrega`. |
| Entregas | El router **sigue** publicando jobs para sus suscripciones activas; cada job termina como `skipped` con `reason: "system_revoked"` (registro terminal en `event_deliveries`; log `status=skipped:system_revoked`). **Esos eventos no se entregan nunca**, ni al reactivar ni al reprocesar. |
| Consumer de su cola | Sigue activo para drenarla. |

Al **reactivar**: sus llamadas vuelven a funcionar y las entregas siguen con los eventos nuevos. Los eventos del período revocado quedan perdidos para ese sistema.

> No revoques un sistema porque su receptor está caído: perdería todos los eventos de ese período. Para un receptor caído, ver [9.12](#912-l-receptor-de-un-sistema-caído).

Si además querés que el router deje de publicar jobs para él (menos carga en su cola), desactivá sus suscripciones (reversible):

```javascript
db.event_subscriptions.updateMany(
  { system: 'mi-sistema', es_activo: true },
  { $set: { es_activo: false, updated_at: new Date() } }
)
```

Anotá cuáles desactivaste (por ejemplo, exportalas antes con `find`) para poder reactivarlas exactamente.

### 6.7 Ver el vínculo de un sistema con su client_id

```javascript
// El client_id de un sistema y si está habilitado en el motor
const s = db.systems.findOne({ name: 'mi-sistema' }, { _id: 0, name: 1, status: 1, auth: 1 })
printjson(s)
db.auth_clients.findOne({ clientId: s.auth.id }, { _id: 0 })
```

| Campo de `auth_clients` | Significado |
|---|---|
| `clientId` | El `client_id` de cuenti-auth. |
| `empresas` | `"todas"` o `"lista"`: el alcance que la plataforma le dio. |
| `enabled` | `true` = puede usar el motor; `false` = deshabilitado (`403`). |
| `createdAt`, `updatedAt` | Fechas de creación y último cambio. |

Para encontrar a qué sistema pertenece un `client_id`:

```javascript
db.systems.findOne({ 'auth.id': '<client_id>' }, { _id: 0, name: 1, status: 1 })
```

El motor no guarda tokens de acceso: no hay nada que identificar por prefijo ni por hash. Los tokens los emite y los revoca cuenti-auth.

### 6.8 Cortar el acceso de un sistema

| Qué querés | Cómo | Efecto |
|---|---|---|
| Que no pueda llamar al API, sin tocar sus entregas | `DELETE /admin/auth-clients/<client_id>` ([5.4](#54-deshabilitar-un-client_id)) | `403 Sistema no habilitado en el motor` en todas sus llamadas, de inmediato. Sus entregas siguen. |
| Que no pueda llamar al API ni reciba entregas | Lo anterior más revocar el sistema ([6.6](#66-estados-del-sistema-revocar-y-reactivar)) | Además, sus jobs terminan `skipped`. |
| Que su credencial de cuenti-auth deje de valer | La plataforma revoca el cliente o rota su clave en cuenti-auth | Sus tokens dejan de validarse (`401`). El motor no puede hacerlo por su cuenta. |

Cada alta y baja queda en `audit_log` ([5.5](#55-listar-y-auditar)).

### 6.9 Cambiar la URL o el token de entrega como administrador

Lo normal es que lo haga el dev con `PATCH /systems/me/delivery`. Si el administrador tiene que hacerlo:

| Opción | Cuándo | Cómo |
|---|---|---|
| `migrate:systems` | Cambiar token, o URL y token. | Manifiesto con `name`, `url`, `token` y **`status` explícito**. Hace ping salvo `--skip-ping`. |
| Mongo, solo la URL | El dev no puede y no tenés el token de entrega. | `db.systems.updateOne({ name: 'mi-sistema' }, { $set: { 'delivery.url': 'https://nuevo.example.com/hook', updatedAt: new Date() } })`. La URL va en claro y no forma parte del cifrado: el token sigue descifrándose. No hay ping ni guarda en el momento, pero la guarda se aplica en cada entrega. |
| Mongo, el token | **Nunca.** | `delivery.token` está cifrado (AES-256-GCM, AAD = nombre); editarlo a mano lo vuelve indescifrable. |

El deliverer lee el sistema en cada intento, así que el cambio vale para los jobs en reintento sin mandarlos a `.failed`.

### 6.10 Eliminar un sistema

No hay endpoint y **no se recomienda** borrar el documento. Consecuencias de `db.systems.deleteOne(...)`:

| Ámbito | Consecuencia |
|---|---|
| Acceso | Sus llamadas a `/systems/me*` y `/eventos` reciben `403 Sistema sin registro de entrega` (su `client_id` sigue habilitado en `auth_clients`). |
| Suscripciones | Quedan en `event_subscriptions`; si estaban activas, el router **sigue** publicando jobs. |
| Colas | En los procesos en marcha, el consumer sigue registrado y los jobs terminan `skipped` con `system_not_found`. **Tras reiniciar**, ningún consumer escucha `<Q>.delivery.<nombre>`: los jobs se **acumulan** sin límite. |
| Nombre | Queda libre: **cualquier `client_id` habilitado sin sistema puede registrarlo** y heredar sus suscripciones (las verá con `GET /eventos` si coincide la empresa de su token) y sus claves de entrega. |

Procedimiento recomendado para dar de baja definitiva (en lugar de borrar):

1. Revocalo ([6.6](#66-estados-del-sistema-revocar-y-reactivar)).
2. Desactivá sus suscripciones (`es_activo: false`).
3. Deshabilitá su `client_id` ([5.4](#54-deshabilitar-un-client_id)).
4. Esperá que `<Q>.delivery.<nombre>` y `.retry` lleguen a 0.
5. **Dejá el documento** con `status: "revoked"` como lápida: así el nombre queda reservado.

Si aun así borrás el documento, hacelo después de los pasos 1–5 y eliminá también sus colas (`<Q>.delivery.<nombre>`, `.retry`, `.failed`) desde RabbitMQ cuando estén vacías, sabiendo que el nombre queda libre.

### 6.11 Consultas mongosh útiles

```javascript
// Sistemas sin secretos
db.systems.find({}, { _id: 0, name: 1, status: 1, 'delivery.url': 1, 'delivery.token.v': 1, createdAt: 1, updatedAt: 1 }).sort({ name: 1 })

// Sistemas sin vínculo con cuenti-auth (necesitan migrate:auth-clients o que su dueño los registre)
db.systems.find({ auth: { $exists: false } }, { _id: 0, name: 1, status: 1 })

// client_id habilitados y deshabilitados
db.auth_clients.find({}, { _id: 0 }).sort({ clientId: 1 })

// client_id habilitados sin sistema registrado
const vinculados = db.systems.distinct('auth.id')
db.auth_clients.find({ enabled: true, clientId: { $nin: vinculados } }, { _id: 0, clientId: 1 })

// Sistemas revocados
db.systems.find({ status: 'revoked' }, { _id: 0, name: 1, updatedAt: 1 })

// Suscripciones por sistema y estado
db.event_subscriptions.aggregate([
  { $group: { _id: { system: '$system', es_activo: '$es_activo' }, n: { $sum: 1 } } },
  { $sort: { '_id.system': 1 } }
])

// Suscripciones activas huérfanas (sistema inexistente) — debe devolver []
const conocidos = db.systems.distinct('name')
db.event_subscriptions.distinct('system', { es_activo: true, system: { $nin: conocidos } })

// Entregas de un sistema con error en el último intento
db.event_deliveries.find({ _id: /:mi-sistema$/, state: 'pending', last_error: { $exists: true } },
  { attempts: 1, last_error: 1, updated_at: 1 }).sort({ updated_at: -1 }).limit(20)

// Entregas omitidas por motivo
db.event_deliveries.aggregate([{ $match: { state: 'skipped' } }, { $group: { _id: '$reason', n: { $sum: 1 } } }])

// Leases vencidos (proceso caído en mitad de un envío)
db.event_deliveries.find({ state: 'processing', lease_until: { $lt: new Date() } }).limit(20)
```

`delivery.url` puede llevar datos sensibles en la ruta o la query (por eso el motor solo registra el origen): no la pegues entera en tickets.

---

## 7. Scripts y herramientas

### 7.1 Scripts de package.json

| Script | Comando | Qué hace | Notas |
|---|---|---|---|
| `dev` | `tsx watch src/index.ts` | Motor en modo desarrollo con recarga. | Necesita devDependencies. |
| `build` | `rm -rf dist && tsc -p tsconfig.json` | Compila a `dist/` borrando antes lo anterior. | Requiere `typescript` (devDependency). |
| `prestart` | `pnpm build` | Corre automáticamente antes de `pnpm start`. | En un host `--prod` hace fallar `pnpm start`. |
| `start` | `node dist/index.js` | Arranca el motor (tras `prestart`). | |
| `start:prod` | `node dist/index.js` | Arranca sin compilar. | Para hosts `--prod`. |
| `start-with-build` | `pnpm build && pnpm start` | Compila y arranca. | Compila dos veces (por `prestart`). |
| `test` | `node --test "dist/**/*.test.js"` | Tests compilados. | Requiere `pnpm build` antes. |
| `test:src` | `tsx --test "src/**/*.test.ts"` | Tests desde el fuente. | |
| `check` | `pnpm run typecheck && pnpm run lint:ci` | Tipos + Biome en modo CI. | |
| `typecheck` | `tsc --noEmit -p tsconfig.json` | Solo tipos. | |
| `lint` / `lint:ci` / `format` | Biome (`lint --write`, `ci`, `format --write`) | Estilo. | `lint` y `format` modifican archivos. |
| `migrate:systems` | `tsx src/scripts/migrateSystems.script.ts` | Carga/corrige sistemas ([6.3](#63-cargar-o-corregir-sistemas-migratesystems)). | |
| `migrate:delivery-jobs` | `tsx src/scripts/migrateDeliveryJobs.script.ts` | Convierte jobs v1 de `.failed` a v2 ([7.4](#74-migratedelivery-jobs)). | |
| `migrate:auth-clients` | `tsx src/scripts/linkAuthClients.script.ts` | Vincula sistemas existentes con su `client_id` ([6.4](#64-vincular-sistemas-existentes-migrateauth-clients)). | |
| `migrate:subscriptions` | `tsx src/scripts/importSubscriptions.script.ts` | Importa suscripciones ([7.5](#75-migratesubscriptions)). | |

### 7.2 Requisitos comunes de los scripts migrate

- Se ejecutan **en el host del motor**, desde el directorio del proyecto (leen `.env`; el schema del entorno se valida igual que en el motor, así que `PORT` tiene que estar definida).
- Cada uno se conecta a Mongo con `MONGODB_URI` y, al conectar, asegura los índices.
- Imprimen el mensaje del error en stderr y salen con código `1` ante un fallo; cierran Mongo (y RabbitMQ si lo usan) al terminar.

| Script | Mongo | pass-manager | RabbitMQ | Red a receptores | Idempotente |
|---|---|---|---|---|---|
| `migrate:systems` | Sí | Sí (llavero) | No | Sí (ping) | Sí |
| `migrate:delivery-jobs` | Sí | Sí (slug de RabbitMQ) | Sí | No | Sí |
| `migrate:auth-clients` | Sí | No | No | No | Sí |
| `migrate:subscriptions` | Sí | No | No | No | Sí (upsert) |

### 7.3 migrate:ip-rules (eliminado)

El script `migrate:ip-rules` y `migrateIpRules.script` se eliminaron en la fase 3 junto con el filtro de IP global. Si quedó `ip_rules` en Mongo, ya no se usa y puede borrarse a mano (`db.ip_rules.drop()`).

### 7.4 migrate:delivery-jobs

Convierte jobs de entrega `version: 1` (formato de versiones anteriores) que hayan quedado en `.failed` al formato `version: 2` que acepta el motor actual.

```bash
pnpm migrate:delivery-jobs
# compilado: node dist/scripts/migrateDeliveryJobs.script.js
```

- Recorre `<Q>.delivery.<nombre>.failed` para cada nombre de `systems` (lo declara si no existía).
- Por cada mensaje: si es `version: 1`, reconstruye el body desde `event.data`, conserva `system`, `event` y las cabeceras `x-*`, lo publica con confirmación en la **misma** `.failed` y luego hace ACK del original. Los mensajes que no son v1 se devuelven intactos; los que no se pueden convertir se devuelven y se informan: `[migrate] <cola>: job no convertido (event.id=<id>): <motivo>`.
- Salida por cola: `<cola>: converted=<n> untouched=<n> failed=<n>`; un error de cola: `<cola>: error: <mensaje>`.
- Código `1` si alguna cola tuvo `failed > 0` o error.
- Idempotente. Los convertidos **siguen en `.failed`**: reprocesalos después ([8.6](#86-reproceso-de-las-colas-failed)).

### 7.5 migrate:subscriptions

Importa suscripciones explícitas **sin** pasar por el productor. No sirve para activar fuentes nuevas.

```bash
pnpm migrate:subscriptions ./suscripciones.json
# compilado: node dist/scripts/importSubscriptions.script.js ./suscripciones.json
```

```json
[
  { "id_empresa": "123", "evento": "invoice_create", "system": "mobile", "es_activo": true },
  { "id_empresa": 456, "eventos": ["payment_create", "payment_update"], "system": "integrador", "es_activo": false }
]
```

| Regla | Detalle |
|---|---|
| Campos | `id_empresa` (número o texto de dígitos sin cero inicial), `evento` y/o `eventos` (al menos uno), `system` (patrón de nombre), `es_activo` **obligatorio**. Campos extra: error. |
| Validación previa | Todo el manifiesto; duplicados (`Duplicate subscription in manifest: ["<empresa>","<evento>","<sistema>"]`); cada `system` con `es_activo: true` debe existir en `systems` (`Subscription manifest references unknown systems: <a>, <b>`). |
| Otros errores | `Subscription manifest must be an array`, `Invalid subscription manifest: <detalle>`, `Usage: pnpm migrate:subscriptions <manifest.json>`. |
| Escritura | Upsert por `(id_empresa, evento, system)`, uno por uno. |
| Salida | `Imported <n> explicit subscriptions`. |
| Código | `0` / `1`. En error imprime el objeto de error completo. |

---

## 8. Operación diaria

### 8.1 Arranque

Secuencia real (`src/index.ts`):

| # | Fase | Log típico | Si falla |
|---|---|---|---|
| 1 | Carga de `.env` | `[Bootstrap] Iniciando cuenti-event-engine { cwd, envPath, envLoaded, nodeEnv, runLoader, runConsumer }` | Aviso `[Bootstrap] No se pudo cargar .env desde cwd…` y sigue con el entorno del proceso. |
| 2 | Validación del entorno | — | `Invalid environment variables` y el proceso termina. |
| 3 | Carga de módulos: lee de pass-manager las credenciales de **MySQL** y **RabbitMQ** | `[EventConfig] trustedProxies=<n>`, `[RabbitMQ] Configuración cargada → target=<amqp(s)://host:puerto/%2F> user=<usuario> vhost=/ (default) protocol=<amqp> slug=<slug>`, `[RabbitMQ] Cola configurada=<Q>` | `Error fetching pass:` (o `LOCAL_SECRETS_FILE …`) y el proceso termina antes de escuchar. |
| 4 | Servidor HTTP | `[App] Módulos cargados, iniciando servidor...`, `Server listening on port <PORT>` | — |
| 5 | `verifyConnections`, en serie y con timeout de 30 s cada uno | `[Health] Verificando MySQL, RabbitMQ, MongoDB y clave de cifrado...`, `[Health] Conectando MySQL...`, `[MySQL] Conexión exitosa (<slug>) → <host>:<puerto>/<base> (user=<usuario>)`, `[Health] Conectando RabbitMQ...`, `[RabbitMQ] Conexión verificada → cola=<Q> prefetch=<n>`, `[Health] Conectando MongoDB...`, `[Mongo] Conexión establecida`, `[Mongo] Verificación de conexión OK`, `[Health] Conectando clave de cifrado de campos...`, `[Health] MySQL, RabbitMQ, MongoDB y clave de cifrado listos.` | `[App] Arranque abortado por fallo de conexión:` + error, y salida con código `1`. |
| 6 | Workers | `[App] Configuración de workers: { runLoader, runConsumer, environmentCode }`; si están apagados: `[App] RUN_LOADER=false — el loader no publicará en la cola.` / `[App] RUN_CONSUMER=false — no hay consumidor activo en la cola.` | — |
| 7 | Consumers | `[DeliveryConsumers] consumer registered queue=<Q>.delivery.<nombre>` por sistema, `[Consumer] Listo para recibir mensajes de: <Q>` | — |

Observaciones:

- El servidor HTTP **ya escucha** durante `verifyConnections`: entre el paso 4 y un eventual aborto en el paso 5 puede atender peticiones (con Mongo caído responderán `503`).
- `verifyConnections` **no** comprueba la clave de administrador (se lee en la primera petición a `/admin/auth-clients`), ni la llave de backend de cuenti-auth (se lee en la primera validación), ni a cuenti-auth, ni el productor, ni Redis. Si `CUENTI_AUTH_URL` o `CUENTI_AUTH_PUBLIC_ORIGIN` están vacías fuera de producción, el arranque avisa: `[App] CUENTI_AUTH_URL o CUENTI_AUTH_PUBLIC_ORIGIN vacío — las rutas autenticadas responderán 503.`
- Errores típicos del paso 5:

| Error | Causa probable |
|---|---|
| `[Health] Timeout (30000ms) esperando MySQL` | MySQL inaccesible o credenciales colgadas. |
| `[Health] Timeout (30000ms) esperando RabbitMQ` / `[RabbitMQ] No se pudo conectar a <destino>: <detalle>` | Broker caído, firewall, credenciales; los intentos se ven como `[RabbitMQ] Intento fallido → <destino> user=<usuario>: <detalle> \| code=<n> \| reason=<texto> \| hint=<pista>`. Pistas: `403` credenciales o permisos del vhost; `404` vhost inexistente; `530` vhost inexistente o sin acceso; `541` cierre por política o límite. |
| `[Mongo] MONGODB_URI no está configurada.` | Variable vacía. |
| Timeout o error de selección de servidor del driver de Mongo (por ejemplo `MongoServerSelectionError`) | Mongo inaccesible (`serverSelectionTimeoutMS`: 10 s). |
| Error de índice único al crear `uniq_*` | Datos duplicados previos en la colección (ver [9.14](#914-n-migración-de-datos-e-índices-en-el-despliegue)). |
| `Keyring invalido: …` | Llavero mal formado (tabla de [2.3](#23-el-llavero-de-cifrado)). |

### 8.2 pm2

`ecosystem.config.cjs` define una app `cuenti-event-engine-new` que ejecuta `node dist/index.js` directamente (no `pnpm`), con `cwd` en el directorio del proyecto, `autorestart: true`, `max_restarts: 10`, `min_uptime: '10s'`, `merge_logs: true`, `time: true` (marca de tiempo en cada línea), `NODE_ENV=production` por defecto y `NODE_ENV=development` con `--env development`. No define `instances` (una instancia) ni `kill_timeout` (se usa el de pm2).

```bash
pnpm install --frozen-lockfile     # en el servidor de producción: no se compila ahí (ver 9.1)
pnpm build
pm2 start ecosystem.config.cjs --env production
pm2 status
pm2 logs cuenti-event-engine-new --lines 200
pm2 restart cuenti-event-engine-new           # relee .env, llavero y clave admin
pm2 save                            # persistir la lista de procesos
```

Para cambiar variables de `.env` basta con `pm2 restart cuenti-event-engine-new` (el motor lee `.env` al arrancar). El despliegue con nixpacks (`nixpacks.toml`) ejecuta `pnpm build` y arranca con `node dist/index.js`.

### 8.3 Apagado ordenado

Al recibir `SIGINT` o `SIGTERM` (cada manejador se registra con `process.once`: una segunda señal **distinta** durante el cierre se ignora, pero una segunda señal **del mismo tipo** ya no tiene manejador y Node termina el proceso de inmediato, sin cierre ordenado):

1. Detiene el loader (no inicia ciclos nuevos) y el descubrimiento de consumers de entrega.
2. Registra `[App] Señal <SIGTERM> recibida, cerrando servicios...`.
3. Cierra el canal y la conexión de RabbitMQ (`[RabbitMQ] Conexión cerrada correctamente.`). Los mensajes sin ACK vuelven a su cola.
4. Cierra Mongo (`[Mongo] Conexión cerrada correctamente.`).
5. Sale con código `0` (también si hubo errores de cierre, que se registran).

No hay timeout propio ni espera a que terminen las entregas en curso, y el servidor HTTP no se cierra explícitamente. Efectos de cortar en mitad de una entrega:

- El mensaje vuelve a la cola y se reprocesará.
- El registro de `event_deliveries` queda `processing` hasta que vence su lease (`DELIVERY_LEASE_MS`, 120 s). Mientras tanto, un reintento encuentra la entrega ocupada (`busy`) y va a `.retry`; al vencer el lease se reclama de nuevo.
- Si el `POST` llegó al receptor pero el motor no alcanzó a registrar `sent`, el evento se reenvía con la misma `Idempotency-Key`: el receptor debe deduplicar.

Si pm2 mata el proceso por `kill_timeout` antes de que cierre, el efecto es el mismo (sin pérdida, con posible reenvío).

### 8.4 Logs

Formato: líneas de texto en stdout/stderr con prefijo de componente (`[App]`, `[Health]`, `[RabbitMQ]`, `[Mongo]`, `[MySQL]`, `[Loader]`, `[Consumer]`, `[DeliveryConsumers]`, `[Deliverer]`, `[EventConfig]`), con marca de tiempo de pm2.

Línea de entrega (una por intento):

```text
[Deliverer] event_id=<id> company=<id_empresa> event=<tipo> system=<nombre> status=<estado> attempt=<n> origin=<https://host:puerto> [error=<origen> responded <código>]
```

`status` puede ser `sent`, `already_completed`, `skipped:inactive_subscription`, `skipped:system_not_found`, `skipped:system_revoked` o `failed:<ClaseDelError>` (por ejemplo `failed:RetryableDeliveryError`, `failed:PermanentDeliveryError`, `failed:BusyDeliveryError`, `failed:UnknownKeyVersionError`).

Qué **nunca** se registra: tokens de sistema, pruebas DPoP, la llave de backend de cuenti-auth, tokens de entrega, la clave de administrador, las cabeceras `Authorization`, `X-Autorizacion-Sistema-Interno` y `DPoP`, el body enviado al receptor, la ruta y la query de las URLs de entrega (solo el origen), contraseñas de MySQL o RabbitMQ.

Qué **sí** se registra y conviene tratar como interno: host, puerto, base y usuario de MySQL; destino y usuario de RabbitMQ; IDs de empresa y de evento; orígenes de las URLs de entrega; el mensaje de errores de procesamiento de lotes (puede citar datos del evento).

### 8.5 Monitoreo recomendado

Hay dos endpoints de estado, **sin autenticación** (para que el monitoreo llegue), que responden solo `{"status":"ok"}` con `200` o `{"status":"unavailable"}` con `503`, sin detalle:

- `GET /health`: liveness. `200` si el proceso responde; no consulta dependencias.
- `GET /ready`: readiness. Comprueba MySQL (`SELECT 1`), MongoDB (`ping`) y la conexión a RabbitMQ, cada una con tope de 2 s; el resultado se reutiliza 2 s. Si una falla responde `503` y el motivo queda en el log: `[Health] /ready: <dependencia> no disponible (<motivo>)`.

El puerto se abre **después** de que MySQL, RabbitMQ, MongoDB y el llavero estén listos: mientras arranca, la conexión es rechazada (no hay `503`). Un `502` o timeout de nginx indica que el proceso no responde.

Un error sin controlar (`unhandledRejection` o `uncaughtException`) se registra como `[App] Promesa rechazada sin controlar:` / `[App] Excepción sin controlar:` y el proceso sale con código 1 para que pm2 lo reinicie.

| Qué vigilar | Cómo | Umbral sugerido |
|---|---|---|
| Profundidad de `.failed` (principal y por sistema) | `rabbitmqctl list_queues name messages consumers` (o la consola de administración) | Cualquier valor > 0 merece revisión diaria. |
| Profundidad de colas de entrega y `.retry` | Ídem | Crecimiento sostenido = receptor lento o caído. |
| Colas de entrega **sin consumers** | Columna `consumers` = 0 | Sistema borrado de `systems` o motor caído. |
| Pendientes en MySQL | `SELECT COUNT(*) FROM log_transacciones.cola_eventos_erp` | Crecimiento sostenido = loader detenido o RabbitMQ caído. |
| Errores de entrega | `grep 'status=failed:' ` en los logs | Picos por sistema. |
| Descubrimiento de sistemas | `[DeliveryConsumers] refresh failed:` | Cualquier aparición. |
| Recuperación de RabbitMQ | `[RabbitMQ] Recovery handoff failed; retaining original message` | Cualquier aparición. |
| Leases | `[Deliverer] Cannot release delivery lease` | Cualquier aparición. |
| Loader | `[Loader] Pending rows retained for retry` | Repetido = MySQL o RabbitMQ con problemas. |
| Errores inesperados del API | `app: error inesperado`, `systemRoutes: error inesperado`, `adminClients: error en <operación> (<NombreDelError>)` | Cualquier aparición. |
| `401` en `/admin/auth-clients` | access log de nginx | Ráfagas = alguien probando claves. |
| `503` en `/systems` y `/eventos` | access log de nginx y log del motor (`cuentiAuth: autenticación no disponible (<motivo>)`) | Cualquier aparición sostenida: cuenti-auth caído, llave de backend rechazada o IP del cliente indeterminada. |
| Reinicios | `pm2 status` (columna de reinicios) | Reinicios repetidos = arranque abortado. |

### 8.6 Reproceso de las colas .failed

No hay herramienta automática ni purga: los mensajes se quedan en `.failed` hasta que el operador actúe. Antes de reprocesar, **arreglá la causa** (leé `x-last-error` del mensaje y `event_deliveries.last_error`).

**Job de entrega** (`<Q>.delivery.<sistema>.failed`):

1. Inspeccioná algunos mensajes (consola de RabbitMQ, "Get messages" con requeue) y su cabecera `x-last-error`.
2. Corregí la causa (receptor, URL, token de entrega, llavero).
3. Republicá cada job en **su propia** cola `<Q>.delivery.<sistema>` (nunca en la de otro sistema: el consumer rechaza jobs de otro sistema con `Delivery job routed to the wrong queue: expected=<a> received=<b>`).
4. Recomendado: publicá con `x-delivery-attempt` en `0` para que tenga todos sus reintentos. Si lo movés conservando las cabeceras (por ejemplo con "Move messages" de la consola, que usa el plugin shovel), funciona si la entrega sale bien, pero si había llegado a `.failed` por agotar reintentos, ante **un solo** fallo vuelve directo a `.failed` (su `x-delivery-attempt` ya supera `MAX_RETRIES`).
5. Confirmá la publicación antes de borrar el original de `.failed`.
6. Las entregas ya `sent` no se reenvían (`already_completed`); las `skipped` tampoco.

**Lote principal** (`<Q>.failed`):

1. Corregí la causa (Mongo caído, evento inválido, RabbitMQ).
2. Republicá el body original en `<Q>` con `x-delivery-attempt` en `0`, conservando todos los IDs de evento del lote.
3. Confirmá la publicación antes de borrar el original.
4. Los destinos ya completados no se reenvían.

Las herramientas de RabbitMQ (consola web, `rabbitmqadmin`, shovel) no forman parte del motor: su uso exacto depende de tu versión de RabbitMQ (**no verificado** en este repositorio).

Si un lote es inválido de forma permanente (por ejemplo, `ERP envelope id_empresa does not match event row`), reprocesarlo volverá a fallar: corregí el dato en origen o descartalo de forma documentada.

### 8.7 Backups

| Qué | Dónde | Por qué | Frecuencia sugerida |
|---|---|---|---|
| `systems` | Mongo | Sistemas, URLs, tokens de entrega cifrados, vínculo con el `client_id`. | Diaria. |
| `auth_clients` | Mongo | Sin esto ningún sistema puede llamar al API hasta que se vuelvan a habilitar los `client_id`. | Diaria. |
| `audit_log` | Mongo | Historial de altas, bajas y vínculos. | Semanal. |
| `event_subscriptions` | Mongo | Suscripciones. | Diaria. |
| `event_deliveries` | Mongo | Deduplicación de entregas en reprocesos. | Diaria (crece sin límite). |
| **Llavero** (`SLUG_FIELD_ENCRYPTION`) | pass-manager | Un backup de `systems` es **inútil** sin las llaves con que se cifró. | Tras cada rotación, en un lugar distinto del backup de Mongo. |
| Clave admin, credenciales MySQL/RabbitMQ, llave de backend de cuenti-auth | pass-manager | Se pueden regenerar (la llave de backend la emite la plataforma). | Según la política de pass-manager. |
| `.env` de producción | Host | Contiene `TECHNICAL_TOKEN` y `EVENT_PRODUCER_KEY`. | Tras cada cambio, cifrado. |

```bash
mongodump --uri="$MONGODB_URI" \
  --collection=systems --collection=auth_clients --collection=audit_log \
  --collection=event_subscriptions --collection=event_deliveries \
  --out=/backups/event-engine/$(date +%F)
```

(La forma de seleccionar varias colecciones depende de la versión de `mongodump`; en algunas versiones se repite el comando por colección. **No verificado** contra tu versión.)

Al restaurar `systems` desde un backup, comprobá que el llavero actual contiene todas las versiones `delivery.token.v` presentes ([2.5](#25-rotación-del-llavero-sin-reinicio)).

### 8.8 Varias instancias

| Elemento | ¿Compartido entre instancias? | Consecuencia |
|---|---|---|
| Datos en Mongo (sistemas, `client_id` habilitados, auditoría, suscripciones, entregas) | Sí | — |
| Colas de RabbitMQ | Sí | Cada instancia registra consumers en todas las colas; los claims de `event_deliveries` evitan envíos concurrentes del mismo evento. |
| Límite de `/admin` | No, por proceso | Límite efectivo N × `AUTH_RATE_LIMIT_PER_HOUR`; un reinicio lo vacía. |
| Llave de backend de cuenti-auth | No, por proceso | Con `CUENTI_BACKEND_KEY` (`.env`) es fija hasta el reinicio. Con pass-manager, cada proceso la relee tras un rechazo, con un intervalo mínimo de 30 s. |
| Caché del llavero | No, por proceso | Cada proceso relee al encontrar una versión desconocida (cada 30 s como mucho). |
| Caché de la clave admin | No, por proceso | Rotarla exige reiniciar **todas**. |
| Loader | — | Recomendación (no impuesta por el código): `RUN_LOADER=true` en **una sola** instancia; varias leerían las mismas filas y publicarían lotes duplicados (las entregas se deduplican por clave, pero se duplica trabajo). |

### 8.9 Eventos sin sistemas suscritos

El loader publica cada lote en RabbitMQ y, **cuando RabbitMQ lo confirma, borra esas filas de `cola_eventos_erp`** (salvo `LOADER_DELETE_PROCESSED=false`, [8.10](#810-convivencia-con-otro-motor-migración)). El router después busca las suscripciones activas de cada evento. Si no hay ninguna (porque no hay sistemas registrados, o nadie activó ese evento para esa empresa), **el evento se descarta**: no se publica ningún job, no queda en ninguna cola y no se puede recuperar. En el log aparece `[Consumer] … sin suscripciones …` por cada evento y el resumen del lote cuenta `skipped=N`.

Consecuencias:

- Un sistema que se registra y activa un evento **recibe solo los eventos posteriores**; no los anteriores.
- Con el motor encendido y ningún sistema suscrito, el motor consume y borra los eventos del ERP sin entregarlos. Si ya hay otro motor leyendo la misma tabla, pueden competir por las filas: ver [8.10](#810-convivencia-con-otro-motor-migración).
- Para que no se consuman eventos antes de tiempo, dejá `RUN_LOADER=false` hasta que haya sistemas suscritos.

### 8.10 Convivencia con otro motor (migración)

Mientras un motor anterior siga leyendo la misma tabla `log_transacciones.cola_eventos_erp`, **solo uno de los dos puede borrar**. Si ambos borran, cada fila la gana el primero que la lee y el otro nunca la ve.

**Configuración del motor nuevo mientras convive:**

| Variable | Valor | Por qué |
|---|---|---|
| `LOADER_DELETE_PROCESSED` | `false` | El loader lee sin borrar; el motor anterior sigue siendo quien limpia la tabla. Es el valor de **producción** para `cola_eventos_erp` (el motor `event-engine` anterior la lee y la borra). `LOADER_ERP2_DELETE_PROCESSED` es independiente y en producción va en `true` ([8.11](#811-flujo-is_cache-cola_eventos_erp2)). |
| `RABBIT_QUEUE_NAME` | Un nombre **distinto** al del motor anterior (`erp.events.new`; el anterior usa `erp.events.batch`, que es también el default de este motor) | Si compartieran la cola, cada motor consumiría lotes del otro. |
| `RUN_LOADER` | `true` | Sin loader no entra ningún evento. |

Cómo funciona con `LOADER_DELETE_PROCESSED=false`:

- Al arrancar toma el `id` más alto que existe en la tabla y solo procesa lo que llegue **después**. Lo que ya estaba, y lo que se genere mientras el motor esté apagado, **no se procesa** (el cursor vuelve a empezar en el `id` máximo en cada inicio).
- Mantiene un cursor en memoria y avanza solo cuando RabbitMQ confirma la publicación. Si la publicación falla, vuelve a leer lo mismo. Reiniciar el motor reinicia el cursor.
- Al arrancar escribe `[Loader] LOADER_DELETE_PROCESSED=false: lee sin borrar la tabla de origen (otro motor es quien borra).` y en cada ciclo `recordsDeleted` es `0`.
- **No hay garantía de entrega de todos los eventos.** El motor anterior puede borrar una fila antes de que el nuevo la lea. Con `POLL_INTERVAL_MS=2000` en ambos, es posible que algún evento se pierda para el nuevo. Para bajar la probabilidad, usá un `POLL_INTERVAL_MS` bastante menor en el motor nuevo (por ejemplo `250`). Es aceptable para que los desarrolladores prueben; **no** para producción definitiva: el motor anterior sigue entregando los eventos a sus propios destinos.
- Un evento sin sistemas suscritos se descarta ([8.9](#89-eventos-sin-sistemas-suscritos)); en este modo eso no destruye nada, porque la tabla la sigue vaciando el motor anterior.

**Comprobá la cola real antes de encender el loader.** Si el secreto del slug `SLUG_QUEUE_CONNECTOR` trae `rabbit_queue_name`, ese valor **gana** sobre `RABBIT_QUEUE_NAME`, y si el motor anterior usa el mismo slug compartirían cola aunque la variable sea distinta. Al arrancar, el log debe decir `[RabbitMQ] Cola configurada=erp.events.new`. Si muestra otro nombre, usá un slug propio para el motor nuevo (`SLUG_QUEUE_CONNECTOR` distinto, con sus mismos datos de conexión y sin `rabbit_queue_name`).

**Registro de sistemas:** no registres en el motor nuevo los nombres que usa el anterior (`general`, `mobile`, etc.) hasta el corte; cada desarrollador registra el suyo.

**Corte (cuando todos migraron):**

1. En el motor anterior, `RUN_LOADER=false` y reinicio; dejá que sus colas lleguen a 0.
2. En el motor nuevo, `LOADER_DELETE_PROCESSED=true` (o quitá la variable) y reinicio: desde ese momento borra lo que publica. Al arrancar sin cursor lee lo que haya en la tabla; las entregas ya enviadas no se repiten porque la clave de entrega (`<ENVIRONMENT_CODE>:erp:<id_empresa>:<id_evento>:<sistema>`) es la misma.
3. Mové el dominio al motor nuevo y apagá el anterior.

**Reversión:** `RUN_LOADER=false` en el motor nuevo. El anterior nunca dejó de funcionar.

### 8.11 Flujo is_cache (cola_eventos_erp2)

Segundo flujo, independiente del normal, para sistemas registrados con `is_cache: true` en el body de `POST /systems/register`. El body es `{ name, delivery: { url, token }, is_cache? }` y se autentica con la credencial de sistema de cuenti-auth (no hay llave de registro ni contraseña). Solo `true` tiene efecto; cualquier otro tipo (por ejemplo la cadena `"true"`) da `400`. El documento queda con `isCache: true`.

| Aspecto | Flujo normal | Flujo `is_cache` |
|---|---|---|
| Tabla de origen | `log_transacciones.cola_eventos_erp` | `log_transacciones.cola_eventos_erp2` (mismas columnas: `id`, `id_empresa`, `data`) |
| Cola de lotes | `<Q>` | `<Q>.erp2` (con `.retry` y `.failed`) |
| Quién recibe | Sistemas suscritos a esa empresa y evento | **Todos** los sistemas con `isCache: true`, sin suscripciones ni validación de empresa |
| Borrado de la tabla | `LOADER_DELETE_PROCESSED` | `LOADER_ERP2_DELETE_PROCESSED` |
| Llave de idempotencia | `<ENVIRONMENT_CODE>:erp:<id_empresa>:<id>:<sistema>` | `<ENVIRONMENT_CODE>:erp2:<id_empresa>:<id>:<sistema>` |

- Los sistemas `is_cache` no reciben eventos del flujo normal aunque tengan suscripciones. La entrega, los reintentos, las colas `.failed` por sistema, el token y la guarda anti-SSRF son los mismos.
- Se define solo al registrar; el dev no puede cambiarlo con `/systems/me/*`. Para convertir un sistema que ya existe, ponelo a mano en el documento de `systems` (`db.systems.updateOne({ name: "x" }, { $set: { isCache: true } })`); el consumer cache lee la lista de sistemas en cada evento, sin reiniciar.
- **Sin sistemas `is_cache` registrados**, el evento se descarta: con `LOADER_ERP2_DELETE_PROCESSED=true` se borra de la tabla sin entregarse. Registrá el sistema antes de que lleguen eventos, o usá `false` mientras tanto.
- **Producción:** `LOADER_ERP2_DELETE_PROCESSED=true`, porque solo este motor lee `cola_eventos_erp2`. En cambio `LOADER_DELETE_PROCESSED=false` para `cola_eventos_erp`, porque el motor anterior la lee y la borra. Con `false` el cursor de solo lectura **arranca en el `id` máximo en cada inicio**: las filas que llegan mientras el motor está apagado se saltan y la tabla crece, porque nadie la limpia. Con `true` el motor nuevo borra lo que publica, así que al arrancar lee lo pendiente y la tabla no crece.
- La tabla `cola_eventos_erp2` debe existir; si no, el loader 2 registra el error de MySQL en cada ciclo y el flujo normal sigue funcionando.
- `RUN_LOADER` y `RUN_CONSUMER` apagan o encienden ambos flujos a la vez.
- Verificación: `SELECT COUNT(*) FROM log_transacciones.cola_eventos_erp2` (debe drenarse), log `[Consumer] … ready` de `<Q>.erp2` y `db.systems.find({ isCache: true }, { name: 1 })`.

---

## 9. Runbooks

Cada runbook indica pasos, comandos, verificación y vuelta atrás. Antes de empezar cualquiera, abrí un ticket y anotá hora y responsable.

### 9.1 (a) Puesta en producción y corte de la autenticación a cuenti-auth

Es un **corte directo**: el binario nuevo deja de aceptar las credenciales propias anteriores y autentica solo con cuenti-auth. No hay período de coexistencia. El núcleo de eventos (loader, RabbitMQ, router, deliverers, contrato de entrega, guarda anti-SSRF y tokens de entrega cifrados) no cambia. Los sistemas conservan su nombre, suscripciones, colas y claves de entrega.

**Prerrequisitos (antes de nada):**

1. **TLS** delante del motor (nginx, [4.4](#44-configuración-recomendada-de-nginx)): el token de sistema y la prueba DPoP viajan en cada petición.
2. **Resolución de IP** correcta: `TRUSTED_PROXY_IPS` con los proxies (IPs o rangos CIDR; en producción `127.0.0.1,::1` más los rangos de Cloudflare); nginx agrega a `X-Forwarded-For` con `$proxy_add_x_forwarded_for`; puerto del motor cerrado al exterior. **Prueba previa al despliegue:** mandá más de `AUTH_RATE_LIMIT_PER_HOUR` peticiones inválidas a `/admin/auth-clients` con un `X-Forwarded-For` falso que cambie en cada llamada y confirmá que terminan en `429` (paso 5 de [4.9](#49-pruebas-de-verificación-del-perímetro)). Una IP indeterminada hace que todas las rutas autenticadas respondan `503`.
3. **Origen público.** `CUENTI_AUTH_PUBLIC_ORIGIN` es exactamente el origen que usan los clientes (`https://host[:puerto]`), porque cuenti-auth lo valida. `CUENTI_AUTH_URL` y `CUENTI_AUTH_PUBLIC_ORIGIN` son obligatorias con `NODE_ENV=production`.
4. **Llave de backend.** La plataforma entrega la llave `cab_...`. Va en `CUENTI_BACKEND_KEY` del `.env` (modo 600, nunca en git; es lo que usa producción) o, con esa variable vacía, en pass-manager bajo `SLUG_CUENTI_BACKEND_KEY` con `{ "key": "cab_..." }`, legible por el token técnico. También tiene que ser legible el slug de la clave de administrador (`SLUG_ADMIN_API_KEY`).
5. **Revisión de URLs de entrega** contra la guarda anti-SSRF (las que fallen irán a `.failed` en cada entrega). En `mongosh`:

   ```javascript
   db.systems.find({}, { _id: 0, name: 1, 'delivery.url': 1 }).forEach((s) => {
     try { print(`${s.name}\t${new URL(s.delivery.url).hostname}`) } catch { print(`${s.name}\tURL INVÁLIDA`) }
   })
   ```

   En el **host del motor**, para cada host:

   ```bash
   getent ahosts <host-de-la-url>       # IPs a las que resuelve
   ip -o addr show | awk '{print $4}'   # IPs de las interfaces del propio host
   ```

   Corregí los sistemas cuyo host resuelva a `127.0.0.0/8`, `::1`, `0.0.0.0/8`, `::`, `169.254.0.0/16`, `fe80::/10`, `100.100.100.200`, `fd00:ec2::254`, `224.0.0.0` o superior, `ff00::/8`, formas IPv6 que embeban esas IPv4 (`::ffff:…`, `64:ff9b::/96`, `2002::/16`, IPv4-compatible, `64:ff9b:1::/48`), o **cualquier IP de las interfaces del host**. Si `DELIVERY_ALLOWED_HOSTS` va a tener valor, cada host debe estar en la lista. Los receptores en el mismo host del motor no se admiten.
6. **Backup** de Mongo y copia de las variables que se van a retirar.

**Preparación (antes del despliegue):**

1. **La plataforma registra cada sistema existente en cuenti-auth** como cliente de tipo *sistema* y entrega su `client_id`. Los sistemas `integrador`, `failsafe` y `failsafe_sesion` (el integrador y el proxy de contingencia) se registran con alcance **`todas`** (todas las empresas), para poder suscribir empresas nuevas de inmediato. Los demás (`general`, `mobile`, `conciliador`, ...) se registran con una lista explícita de empresas (`lista`).
2. Cada dueño implementa la aserción de cliente y **DPoP**, y **prepara sin activar** el formato nuevo: `X-Autorizacion-Sistema-Interno` (o `Authorization: DPoP`) más `DPoP`, y el `id_empresa` de cada escritura en `/eventos` igual a la empresa de su token (`403` si no). Un sistema que atiende varias empresas necesita un token por empresa.
3. Armá el manifiesto que vincula cada sistema con su `client_id` ([6.4](#64-vincular-sistemas-existentes-migrateauth-clients)).

**Pasos del corte:**

1. **Clave de administrador legible.** `openssl rand -base64 32`; el slug `SLUG_ADMIN_API_KEY` (por defecto `event-engine-admin-key`) con `{"key":"<clave>"}`.
2. **Compilar el binario nuevo** (`pnpm build`) y dejarlo en el servidor sin reiniciar todavía. En producción el servidor no es un checkout de git: se compila en local y se sube un tar (ver "Despliegue en el servidor de producción" más abajo).
3. **Variables.** Definí `CUENTI_AUTH_URL` (`https://cta.cuenti.co/cuenti-auth`), `CUENTI_AUTH_PUBLIC_ORIGIN` (`https://event-engine.cuenti.co`), `CUENTI_BACKEND_KEY` (o `SLUG_CUENTI_BACKEND_KEY`), `CUENTI_AUTH_TIMEOUT_MS` y `TRUSTED_PROXY_IPS`. La lista completa está en el checklist del despliegue en producción (más abajo). Quitá las retiradas ([3.3](#33-variables-retiradas)).
4. **Vincular los sistemas** (en el host del motor):

   ```bash
   node dist/scripts/linkAuthClients.script.js <manifiesto.json>
   # en desarrollo: pnpm migrate:auth-clients <manifiesto.json>
   ```

   Hacelo antes o justo después del despliegue: un sistema sin vincular recibe `403 Sistema sin registro de entrega` en `/eventos`.
5. **Desplegar** el binario nuevo: `pm2 restart cuenti-event-engine-new` (solo ese proceso).
6. **Activar los clientes** de inmediato. Ventana: hasta que cada cliente cambie, sus llamadas viejas fallan (`401` con `motivo` `sin_credencial` para `Authorization: Bearer ...`). Mantenela corta.

**Verificación:**

- Log de arranque completo hasta `[Health] MySQL, RabbitMQ, MongoDB y clave de cifrado listos.`, `[EventConfig] trustedProxies=<n>` y `consumer registered` para cada sistema.
- `curl -s -i https://engine.example.com/admin/auth-clients -H "Authorization: Bearer $ADMIN_KEY"` → `200` con la lista de `client_id` habilitados (los vinculados).
- Pruebas de perímetro de [4.9](#49-pruebas-de-verificación-del-perímetro).
- Cada dueño: `GET /systems/me` con su token y DPoP → `200`; `GET /eventos` → sus suscripciones.
- Tras unos minutos: sin crecimiento de `.failed`; líneas `status=sent` para cada sistema activo.

**Vuelta atrás:** ver [9.13](#913-m-restaurar-tras-un-despliegue-fallido).

#### Despliegue en el servidor de producción

Datos del servidor (documentados; no cambian entre despliegues):

| Dato | Valor |
|---|---|
| Servidor | Ubuntu en EC2, host `35.83.60.4`, usuario `ubuntu`, ssh con la llave EC2 del equipo (no la copies a ningún repositorio). |
| Directorio de la app | `/home/ubuntu/apps/cuenti-event-engine-new` |
| Proceso pm2 | `cuenti-event-engine-new` (id 19), puerto `3008` |
| Origen público | `https://event-engine.cuenti.co` (Cloudflare, nginx en el puerto 80, sitio `cuenti-event-engine-v2`, `proxy_pass http://127.0.0.1:3008`) |
| Node | Con nvm. Usá `bash -l` o `source ~/.nvm/nvm.sh` antes de `node`, `pnpm` o `pm2`. |

> **No tocar (mismo host):** el proceso pm2 `event-engine` (`/home/ubuntu/apps/cuenti-event-engine`, puerto `3007`, nginx sitio `cuenti-event-engine`): es el motor anterior, que lee **y borra** `cola_eventos_erp`. Tampoco la entrada pm2 `event-engine2`, que es un resto sin uso. Reiniciá **solo** `cuenti-event-engine-new`; nunca `pm2 restart all` ni `pm2 delete`.

El servidor **no es un checkout de git**. El flujo es compilar en local, subir un tar y reemplazar `dist/` y `src/`:

1. **Compilar en local**: `pnpm install --frozen-lockfile && pnpm build`.
2. **Empaquetar** (desde la raíz del repo):

   ```bash
   tar czf /tmp/cuenti-event-engine-new.tgz dist src package.json tsconfig.json biome.json ecosystem.config.cjs nixpacks.toml .nvmrc
   ```

3. **Subir** el tar al servidor (`scp -i <llave-ec2> ... ubuntu@35.83.60.4:/tmp/`) y entrar por ssh con `bash -l`.
4. **Respaldo** del directorio de la app sin `node_modules`, con marca de tiempo UTC:

   ```bash
   mkdir -p /home/ubuntu/backups
   tar czf /home/ubuntu/backups/cuenti-event-engine-new-$(date -u +%Y%m%dT%H%M%SZ).tgz \
     --exclude=node_modules -C /home/ubuntu/apps cuenti-event-engine-new
   ```

5. **Reemplazar** `dist/` y `src/`: borrá los dos directorios viejos y extraé el tar en `/home/ubuntu/apps/cuenti-event-engine-new` (`tar xzf /tmp/cuenti-event-engine-new.tgz -C /home/ubuntu/apps/cuenti-event-engine-new`).
6. **Dependencias.** Si las `dependencies` de `package.json` no cambiaron, reutilizá `node_modules`. Si cambiaron: `pnpm install --prod` en ese directorio.
7. **`.env`**: si cambió, instalalo con modo 600 (`install -m 600 <archivo> .env`). Nunca va a git.
8. **Reiniciar solo este proceso**: `pm2 restart cuenti-event-engine-new` (y `pm2 save` si cambió la lista de procesos).
9. **Verificar**:
   - `curl http://127.0.0.1:3008/health` → `{"status":"ok"}`.
   - `curl https://event-engine.cuenti.co/health` → `{"status":"ok"}`.
   - Logs: `~/.pm2/logs/cuenti-event-engine-new-out.log` y `~/.pm2/logs/cuenti-event-engine-new-error.log`; el arranque debe llegar a `[Health] MySQL, RabbitMQ, MongoDB y clave de cifrado listos.`
10. **Vincular los sistemas existentes** (solo la primera vez o al sumar sistemas), en el servidor, dentro del directorio de la app:

    ```bash
    node dist/scripts/linkAuthClients.script.js <manifiesto.json>
    ```

    `tsx` no está instalado en producción; `pnpm migrate:auth-clients` es la forma de desarrollo. Manifiesto: `[{"name":"<sistema>","client_id":"<client_id exacto>","empresas":"todas"|"lista"}]` (detalle en [6.4](#64-vincular-sistemas-existentes-migrateauth-clients)).

**Vuelta atrás** (dentro de unos minutos del despliegue): restaurá el respaldo y reiniciá solo este proceso:

```bash
tar xzf /home/ubuntu/backups/cuenti-event-engine-new-<marca>.tgz -C /home/ubuntu/apps
pm2 restart cuenti-event-engine-new
```

El respaldo no incluye `node_modules`: si el despliegue fallido cambió dependencias, reinstalalas con `pnpm install --prod`.

**Checklist del `.env` de producción** (solo nombres; los valores no se escriben en ningún documento):

`NODE_ENV`, `PORT`, `BASE_URL`, `TECHNICAL_TOKEN`, `ENVIRONMENT_CODE` (`PROD`, **una sola vez**), `SLUG_DATABASE`, `SLUG_QUEUE_CONNECTOR`, `SLUG_FIELD_ENCRYPTION`, `SLUG_ADMIN_API_KEY`, `MONGODB_URI`, `RABBIT_QUEUE_NAME`, `RUN_LOADER`, `RUN_CONSUMER`, `LOADER_DELETE_PROCESSED`, `LOADER_ERP2_DELETE_PROCESSED`, `EVENT_PRODUCER_ENABLE_URL`, `EVENT_PRODUCER_KEY`, `CUENTI_AUTH_URL`, `CUENTI_AUTH_PUBLIC_ORIGIN`, `CUENTI_BACKEND_KEY`, `TRUSTED_PROXY_IPS`.

- `LOADER_DELETE_PROCESSED=false` (el motor anterior borra `cola_eventos_erp`) y `LOADER_ERP2_DELETE_PROCESSED=true` (solo este motor lee `cola_eventos_erp2`). Ver [8.11](#811-flujo-is_cache-cola_eventos_erp2).
- `CUENTI_AUTH_URL=https://cta.cuenti.co/cuenti-auth` y `CUENTI_AUTH_PUBLIC_ORIGIN=https://event-engine.cuenti.co`. El host `auth.cuenti.co` es de sandbox: no usar en producción.
- `TRUSTED_PROXY_IPS`: `127.0.0.1,::1` más los rangos de `https://www.cloudflare.com/ips-v4` y `/ips-v6` ([4.3](#43-cómo-se-resuelve-la-ip-del-cliente)). Mantenelos al día.
- **Obsoletas, quitalas si siguen en el `.env`:** `EVENT_CONFIG_TRUST_PROXY_HOPS`, `ADMIN_ALLOWED_IPS`, `ACCESS_TOKEN_GRACE_MS`, `REGISTRATION_KEY_TTL_MS`.

### 9.2 (b) Alta de un dev nuevo

1. Recibí la solicitud del dev y verificá identidad y propósito; anotá ticket.
2. La plataforma registra su sistema en cuenti-auth (tipo *sistema*) y te pasa el `client_id`.
3. Habilitalo: `PUT /admin/auth-clients/<client_id>` con `{ "empresas": "todas" | "lista" }` ([5.3](#53-habilitar-un-client_id-put-adminauth-clientsclient_id)).
4. Si usás `DELIVERY_ALLOWED_HOSTS`, agregá el host de su receptor a la variable y reiniciá (si no, el registro devolverá `422`).
5. Indicale el contrato ([docs/contrato-entregas-v1.md](contrato-entregas-v1.md)): su receptor debe responder `2xx` al ping antes de registrarse.
6. El dev se registra solo (`POST /systems/register`, con su token de sistema y DPoP).
7. Verificá en Mongo: `db.systems.findOne({ name: '<nombre>' }, { _id: 0, name: 1, status: 1, 'delivery.url': 1, auth: 1, createdAt: 1 })`.

**Vuelta atrás:** deshabilitar el `client_id` ([5.4](#54-deshabilitar-un-client_id)); si ya se registró y no debía, revocar el sistema ([6.6](#66-estados-del-sistema-revocar-y-reactivar)).

### 9.3 (c) Habilitar o deshabilitar un client_id

**Habilitar:** `PUT /admin/auth-clients/<client_id>` ([5.3](#53-habilitar-un-client_id-put-adminauth-clientsclient_id) y el ejemplo de [5.7](#57-ejemplo-curl)). Verificación: `200` con `enabled: true`; el dev deja de recibir `403 Sistema no habilitado en el motor`. Vuelta atrás: deshabilitarlo.

**Deshabilitar (cortar el acceso):** `DELETE /admin/auth-clients/<client_id>` ([5.4](#54-deshabilitar-un-client_id)). Verificación: `204`; las llamadas de ese `client_id` responden `403 Sistema no habilitado en el motor`. Vuelta atrás: `PUT` otra vez.

### 9.4 (d) Rotar la clave de administrador

1. Generá la nueva: `openssl rand -base64 32`.
2. Actualizá el payload del slug `SLUG_ADMIN_API_KEY`: `{"key":"<nueva>"}`.
3. Reiniciá **todas** las instancias: `pm2 restart cuenti-event-engine-new` (en cada host).
4. Verificá:

   ```bash
   curl -s -o /dev/null -w '%{http_code}\n' https://engine.example.com/admin/auth-clients -H "Authorization: Bearer $NUEVA"   # 200
   curl -s -o /dev/null -w '%{http_code}\n' https://engine.example.com/admin/auth-clients -H "Authorization: Bearer $VIEJA"   # 401
   ```

   La prueba con la vieja cuenta un fallo para tu IP.
5. Actualizá la clave en el gestor de secretos del equipo y destruí copias de la vieja.

Entre el paso 2 y el 3 la clave vieja sigue valiendo en los procesos en marcha. Si tras reiniciar `/admin/auth-clients` responde `503`, el slug no se puede leer (permiso, payload sin `key`); tras corregirlo, esperá 30 s (caché de fallos) o reiniciá.

**Vuelta atrás:** restaurar la clave anterior en pass-manager y reiniciar.

### 9.5 (e) Rotar el llavero de cifrado

1. Generá la llave: `openssl rand -base64 32`.
2. En pass-manager, en el slug `SLUG_FIELD_ENCRYPTION`: agregá `key_<N+1>` y cambiá `current` a `"<N+1>"`. **No borres** las anteriores.
3. Opcional, recomendado: reinicio escalonado de las instancias (`pm2 restart cuenti-event-engine-new`) para que todas cifren con la versión nueva desde ya. Sin reinicio, cada proceso pasa a la versión nueva cuando encuentra un documento cifrado con ella.
4. Verificá el arranque (`[Health] … clave de cifrado listos.`) y que las entregas siguen (`status=sent`).
5. Para mover documentos viejos a la versión nueva, cada sistema debe cambiar su entrega (`PATCH /systems/me/delivery` con `token`) o el administrador ejecuta `migrate:systems` con sus tokens. Seguí el avance:

   ```javascript
   db.systems.aggregate([{ $group: { _id: '$delivery.token.v', sistemas: { $sum: 1 }, nombres: { $push: '$name' } } }])
   ```

6. Solo cuando ninguna versión vieja aparezca en esa consulta (y en ningún backup que puedas necesitar restaurar), podés retirar su `key_<v>` del payload.

**Vuelta atrás:** devolver `current` al valor anterior (manteniendo la llave nueva si ya hay documentos cifrados con ella) y reiniciar.

### 9.6 (f) Credencial de un sistema filtrada

**Token de sistema o clave de firma de cuenti-auth:**

1. Identificá el sistema y su `client_id` ([6.7](#67-ver-el-vínculo-de-un-sistema-con-su-client_id)).
2. Cortá ya: deshabilitá el `client_id` en el motor (`DELETE /admin/auth-clients/<client_id>`, [5.4](#54-deshabilitar-un-client_id)). Efecto inmediato: `403 Sistema no habilitado en el motor`.
3. Pedí a la plataforma que revoque la credencial en cuenti-auth y emita una nueva con otra clave. El motor no emite ni revoca tokens: sin ese paso, el token filtrado seguiría siendo válido ante cuenti-auth.
4. Cuando el dueño tenga la credencial nueva, volvé a habilitar el `client_id` (`PUT`).
5. Revisá qué hizo el sistema: en Mongo, suscripciones con `updated_at` reciente; en `audit_log`, cambios de habilitación; en nginx, las IP que usaron esas llamadas (el motor no registra tokens).
6. Si las suscripciones fueron alteradas, restauralas (desde backup o con el dueño).

**Token de entrega** (el que el motor envía al receptor): el dueño lo rota con `PATCH /systems/me/delivery` enviando `token`, siguiendo "Rotación de token sin corte" del contrato (su receptor acepta ambos durante la transición). Si el dueño no puede, usá `migrate:systems` con el token nuevo y `status` explícito.

**Verificación:** el `client_id` deshabilitado recibe `403`; tras habilitarlo con la credencial nueva, `GET /systems/me` da `200`.

### 9.7 (g) Sistema comprometido o abusivo

1. **Deshabilitá** su `client_id` ([5.4](#54-deshabilitar-un-client_id)): `403 Sistema no habilitado en el motor` inmediato en sus rutas.
2. **Revocá** el sistema ([6.6](#66-estados-del-sistema-revocar-y-reactivar)) para que sus entregas se omitan.
3. **Pedí a la plataforma** que revoque su credencial en cuenti-auth.
4. **Desactivá** sus suscripciones para que el router deje de generarle jobs (exportalas antes).
5. **Revisá su URL de entrega** (`delivery.url`): si apunta a algo interno sospechoso, documentalo.
6. **Revisá el abuso** de `register` desde su IP en el access log de nginx (`POST /systems/register` con `422` repetidos = sondeo de red interna).
7. Esperá a que su cola de entrega se drene (los jobs terminan `skipped`).
8. Mantené el documento revocado como lápida ([6.10](#610-eliminar-un-sistema)).

**Verificación:** `GET /systems/me` con cualquier token suyo → `403`; su cola de entrega en 0; ningún `status=sent` nuevo para ese sistema.

**Vuelta atrás:** habilitar de nuevo el `client_id`, reactivar el sistema y exactamente las suscripciones exportadas. Los eventos del período revocado no se recuperan.

### 9.8 (h) Lockout del administrador por rate limit

Síntoma: `429 {"message":"Demasiados intentos fallidos"}` en `/admin/auth-clients` incluso con la clave correcta.

1. Confirmá qué IP ve el motor para vos: ya no hay respuesta que la muestre; buscá tus peticiones en el access log de nginx (`$remote_addr`) y comprobá que es la tuya y no la del proxy.
2. Si esa IP es compartida (NAT de oficina) o es la del propio proxy (todos los clientes comparten bucket por un `TRUSTED_PROXY_IPS` o un nginx mal configurado), corregí la causa primero ([4.3](#43-cómo-se-resuelve-la-ip-del-cliente)).
3. Opciones para recuperar el acceso:
   - Esperar a que venza la ventana (1 h desde el primer fallo contado).
   - Usar otra IP de salida (el límite es por IP).
   - Reiniciar las instancias (`pm2 restart cuenti-event-engine-new`): los contadores están en memoria y se vacían.
4. Si los fallos no fueron tuyos, alguien está probando claves: revisá el access log de nginx (`401` en `/admin/auth-clients`), considerá rotar la clave ([9.4](#94-d-rotar-la-clave-de-administrador)) y bloquear la IP de origen en nginx o el firewall.

**Verificación:** `GET /admin/auth-clients` con la clave correcta → `200`.

### 9.9 (i) pass-manager caído o permiso faltante

| Momento | Efecto |
|---|---|
| Arranque | No arranca: MySQL y RabbitMQ se leen al cargar módulos (`Error fetching pass:`); el llavero en `verifyConnections`. pm2 reintenta. |
| En marcha | Sigue funcionando con lo que ya tiene en memoria: pool de MySQL, conexión de RabbitMQ, llavero en caché, clave admin y llave de backend si ya se habían leído. |
| En marcha, clave admin aún no leída o permiso faltante en su slug | `/admin/auth-clients` → `503 Autenticación no disponible` (se reintenta cada 30 s). El resto del API funciona. |
| En marcha, llave de backend aún no leída o rechazada por cuenti-auth | `/systems` y `/eventos` → `503 Autenticación no disponible` hasta que se pueda leer una llave válida. |
| En marcha, rotación de llavero pendiente | La relectura `fresh` falla: las entregas de sistemas con la versión nueva fallan y se reintentan hasta `.failed`. |

Pasos:

1. Confirmá el alcance: ¿falla todo (`Error fetching pass:` en el arranque), solo `/admin` (`503`) o solo `/systems` y `/eventos`?
2. Si es permiso: revisá que el token técnico tenga lectura sobre el slug afectado en `ENVIRONMENT_CODE`.
3. Si es caída: **no reinicies** el motor mientras pass-manager no responda (perderías lo que tiene en memoria y no volvería a arrancar).
4. Tras restablecerlo: si `/admin` o las rutas autenticadas daban `503`, esperá 30 s; si hay `.failed` por versión de llave desconocida, reprocesalos ([8.6](#86-reproceso-de-las-colas-failed)).

### 9.10 (j) Mongo caído

| Ámbito | Efecto |
|---|---|
| `/admin/auth-clients` | `503 No se pudo completar la operación sobre auth_clients`. |
| `/systems/*` y `/eventos` | `503 Autenticación no disponible` (no se puede consultar `auth_clients` ni el registro de entrega). |
| Router | No puede leer suscripciones: el lote va a `<Q>.retry` y, tras `MAX_RETRIES`, a `<Q>.failed` (unos 2,5 min con los valores por defecto). |
| Deliverer | No puede leer suscripción, claim ni sistema: los jobs van a `.retry` y luego a `.failed`. |
| Loader | No depende de Mongo: sigue publicando lotes en `<Q>`. |
| Arranque | Abortado (`[Health] Conectando MongoDB...` sin éxito). |

Pasos:

1. Restablecé Mongo.
2. Si la caída fue breve (< `MAX_RETRIES` × `DELIVERY_RETRY_DELAY_MS`), los reintentos lo absorben.
3. Si fue más larga: reprocesá `<Q>.failed` y las `.failed` de entrega ([8.6](#86-reproceso-de-las-colas-failed)).
4. Si la caída es prolongada y querés evitar llenar `.failed`, poné `RUN_CONSUMER=false` y reiniciá: los lotes esperan en `<Q>` (el loader sigue). Al volver Mongo, `RUN_CONSUMER=true` y reiniciá.

### 9.11 (k) RabbitMQ caído o cola creciendo

**RabbitMQ caído:**

| Ámbito | Efecto |
|---|---|
| API | Funciona (no usa RabbitMQ). |
| Loader | La publicación falla (timeout de 30 s) o queda esperando la reconexión: las filas se quedan en MySQL (`[Loader] Pending rows retained for retry` si falla). Sin pérdida. |
| Consumers | Se reconectan solos (reintento cada 5 s, heartbeat 30 s); los mensajes sin ACK vuelven a su cola. Logs: `[RabbitMQ] Desconexión (<destino>): …`, `[RabbitMQ] Intento fallido → …`, `[RabbitMQ] Conexión establecida → …`. |
| Arranque | Abortado tras 30 s (`[Health] Timeout (30000ms) esperando RabbitMQ`). |

Pasos: restablecé el broker; verificá `[RabbitMQ] Conexión establecida` y que la tabla `log_transacciones.cola_eventos_erp` vuelve a bajar.

**Cola creciendo:**

| Cola que crece | Causa probable | Acción |
|---|---|---|
| `<Q>` | Router detenido (`RUN_CONSUMER=false`, motor caído) o lento (`MAX_WORKERS`). | Revisá el proceso; subí `MAX_WORKERS` si Mongo y RabbitMQ lo soportan. |
| `<Q>.retry` / `<Q>.failed` | Mongo con errores o lotes inválidos. | Log `[Consumer] Fallos en batch:`; [9.10](#910-j-mongo-caído). |
| `<Q>.delivery.<s>` con consumers | Receptor lento o caído. | [9.12](#912-l-receptor-de-un-sistema-caído). |
| `<Q>.delivery.<s>` **sin** consumers | Sistema inexistente en `systems` (borrado) o motor caído. | [6.10](#610-eliminar-un-sistema). |
| `<Q>.delivery.<s>.failed` | Errores permanentes o reintentos agotados. | `x-last-error`; [8.6](#86-reproceso-de-las-colas-failed). |

### 9.12 (l) Receptor de un sistema caído

Qué pasa: cada job de ese sistema falla (`status=failed:RetryableDeliveryError … error=<origen> responded 503` o `Request to <origen> failed (<ErrorName>)`), pasa por `.retry` y, tras unos 2,5 minutos (valores por defecto), termina en `<Q>.delivery.<sistema>.failed`. Los demás sistemas no se ven afectados (colas independientes).

1. Confirmá con el dueño que su receptor está caído (no un problema del motor): mirá `x-last-error` y el log `[Deliverer] … system=<sistema>`.
2. **No** revoques el sistema ni desactives sus suscripciones: los eventos de ese período se perderían para él.
3. Si la caída va a ser larga, no hay pausa por sistema: los jobs irán acumulándose en su `.failed`, que es donde deben esperar. Subir `MAX_RETRIES` o `DELIVERY_RETRY_DELAY_MS` es global y requiere reinicio; no suele valer la pena.
4. Cuando el receptor vuelva (o el dueño corrija su URL o token con `PATCH /systems/me/delivery`), reprocesá su `.failed` ([8.6](#86-reproceso-de-las-colas-failed)).
5. Verificá `status=sent` para ese sistema y su `.failed` en 0.

Casos especiales:

| `x-last-error` | Significado | Acción |
|---|---|---|
| `<origen> responded 401` / `403` | El receptor rechaza el token de entrega. Reintentable. | El dueño alinea el token (`PATCH /systems/me/delivery`). |
| `<origen> responded 404` / `400` / `3xx` | Permanente: va directo a `.failed`. | El dueño corrige la URL o su receptor. |
| `<origen> apunta a una dirección no permitida` | La URL resuelve ahora a una IP prohibida. Permanente. | El dueño corrige DNS o URL. |
| `<origen> no está en la lista de hosts permitidos` | Host fuera de `DELIVERY_ALLOWED_HOSTS`. Permanente. | Agregar el host o cambiar la URL. |
| `<origen> no se pudo resolver` | DNS. Reintentable. | Revisar DNS. |
| `Llave desconocida para la version <v>` | Llavero sin esa versión. | [9.5](#95-e-rotar-el-llavero-de-cifrado) / [2.7](#27-qué-pasa-si-se-pierde-cada-secreto). |

### 9.13 (m) Restaurar tras un despliegue fallido

**Servidor de producción (EC2):** el rollback habitual es restaurar el respaldo que se hizo antes del despliegue (`tar xzf /home/ubuntu/backups/cuenti-event-engine-new-<marca>.tgz -C /home/ubuntu/apps` y `pm2 restart cuenti-event-engine-new`); ver "Despliegue en el servidor de producción" en [9.1](#91-a-puesta-en-producción-y-corte-de-la-autenticación-a-cuenti-auth). Los pasos siguientes aplican a un retroceso a la versión anterior **con autenticación propia**.

**Rollback a la versión anterior (antes del corte de cuenti-auth):**

1. Si el binario nuevo llegó a procesar: poné `RUN_LOADER=false`, reiniciá, y dejá que drene `<Q>`, las colas de entrega y las `.retry` hasta 0. Pará.
2. Desplegá el binario anterior.
3. **Restaurá** en su entorno las variables retiradas que usaba: `REGISTRATION_KEY_TTL_MS`, `ACCESS_TOKEN_GRACE_MS`, `EVENT_CONFIG_TRUST_PROXY_HOPS` (y, si volvés a una versión aún anterior, `EVENT_CONFIG_ALLOWED_IPS`, `EVENT_CONFIG_BLOCKED_IPS`, `FAILSAFE_API_KEY`, `FAILSAFE_SESION_API_KEY`; y, antes de la fase 1, las de las herramientas fijas: `MOBILE_WEBHOOK_URL`, las `*_SECRET`, `SLUG_J4PRO_BASES`, etc.).
4. Los clientes ya pasados a cuenti-auth vuelven a sus llamadas anteriores.
5. Arrancá y verificá.

Qué queda inerte en Mongo (no molesta a la versión anterior): `auth_clients`, `audit_log` y el campo `systems.auth`. Las colecciones `system_tokens` y `registration_keys` y el campo `passwordHash` no se tocaron, así que la versión anterior vuelve a funcionar como estaba. Advertencia: `migrate:auth-clients` cambia `auth` y `updatedAt` de los sistemas existentes, y los sistemas registrados con la versión nueva no tienen contraseña ni tokens: tras un rollback esos sistemas no pueden obtener credenciales de la versión anterior.

Limitaciones: los jobs `version: 2` que estén en `.failed` no los procesa un binario anterior a la fase 1 (no hay conversión inversa); guardalos para reenviarlos con el binario nuevo o tratalos a mano.

**Despliegue que no arranca (sin rollback):** leé el primer error del log de arranque y buscá la fila en [8.1](#81-arranque) o en [11](#11-troubleshooting). Lo más común: entorno inválido (incluidas `CUENTI_AUTH_URL` y `CUENTI_AUTH_PUBLIC_ORIGIN` con `NODE_ENV=production`), llavero mal formado, permiso del token técnico.

### 9.14 (n) Migración de datos e índices en el despliegue

- Los índices (`uniq_system_name`, `uniq_company_event_system` y los de `auth_clients`) se crean automáticamente al conectar cada proceso. No hay que ejecutar nada.
- Si un índice único no se puede crear porque hay duplicados, la conexión a Mongo falla y el arranque se aborta. Buscá los duplicados:

  ```javascript
  db.event_subscriptions.aggregate([{ $group: { _id: { e: '$id_empresa', v: '$evento', s: '$system' }, n: { $sum: 1 } } }, { $match: { n: { $gt: 1 } } }])
  ```

- El usuario de Mongo necesita permiso para crear índices (por ejemplo, el rol `readWrite` sobre la base).
- No hay migración de documentos al desplegar: `systems` se amplía con `auth` solo al vincular un sistema (`migrate:auth-clients`) o al registrarse.
- Jobs `version: 1` en `.failed` de versiones anteriores: `migrate:delivery-jobs` ([7.4](#74-migratedelivery-jobs)).
- Suscripciones activas huérfanas: consulta de [6.11](#611-consultas-mongosh-útiles); deben ser `[]`.

---

## 10. Seguridad

### 10.1 Modelo de amenazas resumido

| Actor | Qué puede hacer | Qué no puede hacer |
|---|---|---|
| Cualquiera en Internet (sin credencial) | Preflight CORS; `/health` y `/ready`; intentar la clave admin en `/admin/auth-clients` (30 fallos por hora e IP); llamar a `/systems` y `/eventos` sin credencial (`401`; no llega a cuenti-auth). | Registrar un sistema, usar `/eventos`, ver datos. |
| Titular de un token de sistema de cuenti-auth con `client_id` **no** habilitado | Llegar hasta el control de habilitación (cuenti-auth valida su token). | Cualquier operación: `403 Sistema no habilitado en el motor`. |
| Titular de un token de sistema con `client_id` habilitado | `register` (con ping a una URL que pase la guarda) si todavía no tiene sistema; usar el `motivo` del `422` como sonda limitada de red interna; saber si un nombre existe (`409`); ver su sistema, cambiar su URL/token de entrega y gestionar **sus** suscripciones en la empresa de su token. | Ver o tocar otros sistemas (el sistema sale del `client_id`; `system` en el body da `400`); operar en otra empresa (`403`). |
| Titular de la clave admin | Habilitar, deshabilitar y listar `client_id`. | Crear, revocar o ver sistemas ni suscripciones por API. |
| Acceso a Mongo | Revocar/reactivar sistemas, editar `auth_clients` y suscripciones, leer tokens de entrega **cifrados**. | Descifrar tokens de entrega sin el llavero. |
| Acceso al host o a pass-manager con el token técnico | Leer el llavero y descifrar todos los tokens de entrega; leer credenciales de MySQL/RabbitMQ, la clave admin y la llave de backend de cuenti-auth. | — |

### 10.2 Controles implementados

| Control | Dónde |
|---|---|
| Identidad delegada a cuenti-auth: token de sistema y DPoP validados en cada petición, sin caché; falla cerrado. | `src/services/cuentiAuth/cuentiAuth.guard.ts`, `validar.client.ts` |
| Lista de `client_id` habilitados (`auth_clients`) y registro de entrega por sistema. | `src/services/cuentiAuth/`, `src/services/identity/systemIdentity.guard.ts` |
| Empresa del token obligatoria en `/eventos`. | `src/services/eventConfig/eventConfig.route.ts` |
| IP del cliente estricta (`TRUSTED_PROXY_IPS`); indeterminada = `503`. | `src/services/eventConfig/ipAccess.guard.ts` |
| `/admin` con clave en tiempo constante y nunca registrada. | `src/services/access/adminAuth.guard.ts` |
| Clave admin ausente → `503`, nunca abierto. | `src/services/access/adminKey.loader.ts` |
| Límite por IP de intentos fallidos en `/admin`. | `src/app.ts`, `src/services/access/rateLimiter.guard.ts` |
| Auditoría de altas, bajas y vínculos de `client_id` (`audit_log`). | `src/services/access/adminClients.route.ts`, `src/services/cuentiAuth/linkAuthClients.service.ts` |
| Sistema tomado del token, bodies estrictos. | `src/services/eventConfig/eventConfig.route.ts`, `src/services/identity/system.route.ts` |
| Token de entrega cifrado AES-256-GCM con AAD = nombre. | `src/services/systems/fieldCipher.service.ts` |
| Guarda anti-SSRF en registro, cambio, ping y **cada entrega**, sobre IPs resueltas; sin redirecciones. | `src/services/delivery/deliveryUrl.guard.ts`, `webhook.client.ts` |
| Logs sin secretos ni rutas de URL (solo origen). | `src/services/orchestrator/deliverer.service.ts`, `webhook.client.ts` |
| `/admin` va antes de `express.json()` con su propio límite de 1 kB. | `src/app.factory.ts` |
| Errores internos sin traza ni HTML (`Error interno`). | `src/app.factory.ts` |
| `LOCAL_SECRETS_FILE` prohibido en producción. | `src/utils/passManager.client.ts` |
| Colas forzadas a durables; publicaciones confirmadas. | `src/libs/rabbitMQ/rabbitMQ.client.ts` |

### 10.3 Riesgos aceptados y residuales

| Riesgo | Detalle | Estado |
|---|---|---|
| DNS rebinding | La guarda comprueba las IP resueltas, pero la conexión del `fetch` no se fija a ellas: queda una ventana pequeña entre comprobación y conexión. | Residual. |
| IP propia detrás de NAT | Solo se comparan las direcciones de las interfaces del host; la IP pública o de NAT del motor no se detecta como "propia". | Residual. |
| `motivo` del `422` como sonda | Expone origen y código o clase de error (por ejemplo `AbortError`) de URLs internas permitidas (rangos privados). Cualquier `client_id` habilitado puede usar `register` o `PATCH /systems/me/delivery` como sonda limitada de puertos internos. | Aceptado. |
| Token de entrega en memoria | Se descifra en cada intento y vive en memoria del proceso durante el envío. | Inherente. |
| Falsificación de IP | Si un proxy no agrega su salto a `X-Forwarded-For` o `TRUSTED_PROXY_IPS` es incorrecta (por ejemplo, falta un rango de Cloudflare): permite evadir o mal atribuir el límite de `/admin` y enviar una IP errónea a cuenti-auth. | Mitigable por configuración ([4.3](#43-cómo-se-resuelve-la-ip-del-cliente)). |
| Dependencia de cuenti-auth | Si cuenti-auth o la llave de backend fallan, las rutas autenticadas responden `503`. Las entregas y `/admin` siguen. | Aceptado; fallar cerrado es deliberado. |
| Servicio accesible desde internet | Decisión aceptada: sin filtro de red, el control de acceso es cuenti-auth más la lista de `client_id` habilitados. | Aceptado; TLS en nginx, límite de `/admin`, guarda anti-SSRF ([5](#5-autenticación-con-cuenti-auth-y-clientes-habilitados)). |
| Lockout del admin | IP compartida o resolución de IP errónea. | Aceptado; [9.8](#98-h-lockout-del-administrador-por-rate-limit). |
| Enumeración de nombres | `409` en `register` revela nombres ocupados. | Aceptado por diseño. |
| Límite de `/admin` por proceso | N instancias multiplican el límite; un reinicio lo vacía. | Aceptado. |
| `migrate:systems` sin guarda | Carga URLs sin pasar por la guarda (solo ping). | Operacional: revisar antes. |

### 10.4 Datos sensibles y dónde viven

| Dato | Dónde | Cómo se protege |
|---|---|---|
| Token de sistema y prueba DPoP | Solo en tránsito, en cada petición. El motor no los guarda ni los registra. | TLS; nunca en logs. |
| `client_id` habilitados | `auth_clients` (`clientId`, `empresas`, `enabled`). | No son secretos. |
| Vínculo sistema–`client_id` | `systems.auth`. | No es secreto. |
| Token de entrega | `systems.delivery.token` (`v`, `iv`, `tag`, `data`). | AES-256-GCM con el llavero; AAD = nombre. |
| URL de entrega | `systems.delivery.url`, en claro. | Los logs solo muestran el origen. |
| Llavero | pass-manager (`SLUG_FIELD_ENCRYPTION`); memoria del proceso. | Permisos de pass-manager. |
| Clave admin | pass-manager (`SLUG_ADMIN_API_KEY`); memoria del proceso. | Nunca en logs ni respuestas. |
| Llave de backend de cuenti-auth | `.env` (`CUENTI_BACKEND_KEY`, modo 600) o pass-manager (`SLUG_CUENTI_BACKEND_KEY`); memoria del proceso. | Nunca en logs ni respuestas. |
| Credenciales MySQL y RabbitMQ | pass-manager; memoria. | Solo host y usuario en logs. |
| `TECHNICAL_TOKEN`, `EVENT_PRODUCER_KEY` | `.env` / entorno del proceso. | Permisos del archivo (`600`) y del usuario del servicio. |
| Detalle de errores de entrega | `event_deliveries.last_error`, cabecera `x-last-error`. | Origen y código, sin token ni ruta (para errores de entrega). |
| Historial de habilitaciones | `audit_log`. | Acceso a Mongo. |

### 10.5 Hardening recomendado

1. TLS en nginx con redirección de `80` a `443` y HSTS.
2. Puerto del motor cerrado al exterior; `proxy_pass` a `127.0.0.1`.
3. `X-Forwarded-For` agregado con `$proxy_add_x_forwarded_for` y `TRUSTED_PROXY_IPS` con los proxies (IPs o rangos CIDR); probar con el paso 5 de [4.9](#49-pruebas-de-verificación-del-perímetro) tras cada cambio.
4. `client_max_body_size 1m`; timeouts de nginx razonables.
5. `DELIVERY_ALLOWED_HOSTS` si los receptores son un conjunto conocido.
6. Rotación periódica de la clave admin (por ejemplo trimestral) y del llavero (por ejemplo anual), y siempre tras la salida de un administrador.
7. Habilitar un `client_id` solo cuando haya un alta pendiente, y auditar mensualmente los `client_id` y sistemas sin uso.
8. `.env` con permisos `600`, propiedad del usuario del servicio; nunca en el repositorio.
9. Backups cifrados de Mongo y del llavero, en ubicaciones separadas.
10. Alertas sobre `.failed`, `401` en `/admin/auth-clients`, `503` sostenidos en `/systems` y `/eventos`, y reinicios de pm2.

---

## 11. Troubleshooting

### 11.1 Árboles de decisión

Un dev recibe `403 Sistema no habilitado en el motor`:

```mermaid
flowchart TD
    A["El dev recibe 403 Sistema no habilitado en el motor"] --> B{"¿Está su client_id en auth_clients?"}
    B -->|"no"| C["PUT /admin/auth-clients/client_id"]
    B -->|"sí"| D{"¿enabled es true?"}
    D -->|"no"| E["Alguien lo deshabilitó: revisar audit_log y volver a habilitar si corresponde"]
    D -->|"sí"| F["Revisar que el client_id del token es el que se habilitó (cuenti-auth lo informa en la validación)"]
```

Jobs de un sistema en `.failed`:

```mermaid
flowchart TD
    A["Jobs en Q.delivery.sistema.failed"] --> B{"¿Qué dice x-last-error?"}
    B -->|"responded 401 o 403"| C["Token de entrega desalineado: PATCH /systems/me/delivery"]
    B -->|"responded 5xx o failed AbortError"| D["Receptor caído o lento: esperar a que vuelva"]
    B -->|"responded otro 4xx o 3xx"| E["URL o receptor incorrecto: corregir la URL"]
    B -->|"apunta a una dirección no permitida"| F["URL interna o propia: corregir URL o DNS"]
    B -->|"Llave desconocida para la version"| G["Restaurar esa versión en el llavero"]
    C --> H["Reprocesar la cola .failed"]
    D --> H
    E --> H
    F --> H
    G --> H
```

El motor no arranca:

```mermaid
flowchart TD
    A["El proceso termina al arrancar"] --> B{"¿Último mensaje?"}
    B -->|"Invalid environment variables"| C["Variable inválida: revisar sección 3"]
    B -->|"Error fetching pass"| D["pass-manager, TECHNICAL_TOKEN o permiso del slug"]
    B -->|"Health Timeout esperando servicio"| E["MySQL, RabbitMQ o MongoDB inaccesible"]
    B -->|"Keyring invalido"| F["Payload del llavero: tabla de la sección 2.3"]
    B -->|"MONGODB_URI no está configurada"| G["Definir MONGODB_URI"]
```

### 11.2 Tabla de síntomas

| # | Síntoma | Causa probable | Cómo comprobar | Solución |
|---|---|---|---|---|
| 1 | El proceso termina al arrancar con `Invalid environment variables`. | Una variable no cumple el schema (booleano `yes`, entero `0`, `PORT` ausente, `AUTH_RATE_LIMIT_PER_HOUR=0`). | Compará `.env` con [3.2](#32-tabla-completa-de-variables). | Corregí el valor y reiniciá. |
| 2 | `[Bootstrap] No se pudo cargar .env desde cwd…` | pm2 o el script se ejecuta desde otro directorio. | `pm2 describe cuenti-event-engine-new` (cwd). | Usá `ecosystem.config.cjs` o `cd` al proyecto. |
| 3 | `Error fetching pass:` al arrancar; no llega a `Server listening`. | pass-manager caído, `TECHNICAL_TOKEN` o `BASE_URL` erróneos, slug inexistente o sin permiso. | Probá el slug con las herramientas de pass-manager. | [9.9](#99-i-pass-manager-caído-o-permiso-faltante). |
| 4 | `LOCAL_SECRETS_FILE no se permite con NODE_ENV=production` | Variable de pruebas en producción. | `.env`. | Quitá `LOCAL_SECRETS_FILE`. |
| 5 | `LOCAL_SECRETS_FILE no tiene el slug "<slug>"` | Falta el slug en el JSON local. | El archivo. | Agregá el slug. |
| 6 | `[RabbitMQ] Faltan credenciales en el payload (host, port, username, password o URL completa).` | Payload de RabbitMQ incompleto. | Campos del slug `SLUG_QUEUE_CONNECTOR`. | Completá campos ([2.2](#22-lista-completa-de-slugs)). |
| 7 | `[Health] Timeout (30000ms) esperando RabbitMQ`, precedido de líneas `[RabbitMQ] Intento fallido → …` con `hint=Credenciales inválidas o usuario sin permiso sobre el vhost.` | Usuario o contraseña, o sin permisos en `/`. | `rabbitmqctl list_permissions -p /`. | Corregí credenciales o permisos. |
| 8 | `[Mongo] MONGODB_URI no está configurada.` | Variable vacía. | `.env`. | Definila. |
| 9 | `Keyring invalido: "current" (2) no tiene llave` | Se cambió `current` sin agregar `key_2`. | Campos del slug del llavero. | Agregá la llave o volvé `current` atrás. |
| 10 | `Keyring invalido: la llave 1 debe tener 32 bytes` | Llave generada con otro tamaño o formato. | Longitud (44 caracteres con `=`). | `openssl rand -base64 32`. |
| 11 | `Keyring invalido: "keys" no es un JSON valido (… comillas tipograficas 4 …)` | JSON pegado con comillas tipográficas o simples. | Los recuentos del mensaje. | Pasá al formato plano `key_<versión>`. |
| 12 | `Keyring invalido: la llave 1 no es base64` | Base64url (`-`, `_`), espacios o saltos de línea. | El valor. | Base64 estándar sin espacios. |
| 13 | `Keyring invalido: use "keys" o campos "key_<version>", no ambos` | Payload mixto. | Campos del slug. | Elegí una forma. |
| 14 | `/admin/auth-clients` → `503 Autenticación no disponible`. | Slug de la clave inexistente, sin permiso, sin `key` o vacía; pass-manager caído; fallo recordado 30 s; o IP del cliente indeterminada. | Log `Error fetching pass:`; `X-Forwarded-For` del proxy. | Corregí y esperá 30 s o reiniciá. |
| 15 | `/admin/auth-clients` → `401 Clave de administrador inválida` con la clave "correcta". | Falta `Bearer `; salto de línea copiado; se rotó la clave sin reiniciar (el proceso sigue con la vieja); otra instancia con otra clave. | Probá con la clave anterior; `printf '%s' "$ADMIN_KEY" \| wc -c`. | Reiniciá todas las instancias tras rotar; limpiá la clave. |
| 16 | `/admin/auth-clients` → `429 Demasiados intentos fallidos`. | 30 fallos en la ventana desde la IP resuelta. | IP vista en el access log de nginx. | [9.8](#98-h-lockout-del-administrador-por-rate-limit). |
| 17 | `PUT` o `DELETE /admin/auth-clients/<client_id>` → `503 No se pudo completar la operación sobre auth_clients`. | Mongo no respondió. | Log `adminClients: error en <operación> (<NombreDelError>)`; logs de Mongo. | [9.10](#910-j-mongo-caído). |
| 18 | `GET /admin/ips` (u otra ruta o método bajo `/admin`) → `404 No encontrado`. | Solo existen `GET /admin/auth-clients` y `PUT` y `DELETE /admin/auth-clients/<client_id>`. | La ruta y el método. | Usá las rutas de [5](#5-autenticación-con-cuenti-auth-y-clientes-habilitados). |
| 19 | `register` → `400 Body inválido`. | Falta o sobra un campo (body estricto: solo `name`, `delivery` e `is_cache`; `is_cache` tiene que ser booleano), o falta `Content-Type: application/json`. | Repetí con `-v`. | El dev corrige el body. |
| 20 | Cualquier ruta autenticada → `401 Token inválido` con `motivo`. | `sin_credencial` (falta el token, o usa `Bearer`), `dpop` (falta la cabecera `DPoP`), `tipo` (no es un token de sistema), `ambigua` (las dos formas de credencial) u otro motivo de cuenti-auth. | El `motivo` de la respuesta; log de nginx. | El dev corrige su cliente ([5.1](#51-cómo-se-autentica-una-llamada-de-un-sistema)). Una prueba DPoP no se puede reutilizar. |
| 21 | Cualquier ruta autenticada → `403 Sistema no habilitado en el motor`. | El `client_id` no está en `auth_clients` o está deshabilitado. | `db.auth_clients.findOne({ clientId: "<id>" })`; `audit_log`. | `PUT /admin/auth-clients/<client_id>` ([5.3](#53-habilitar-un-client_id-put-adminauth-clientsclient_id)). |
| 22 | El límite de `/admin` se agota para todos desde la IP `127.0.0.1` o `::1`. | nginx no agrega la IP de origen a `X-Forwarded-For` (o la sobrescribe con `$remote_addr` detrás de Cloudflare), o `TRUSTED_PROXY_IPS` no incluye a Cloudflare o a nginx y todos llegan con la IP del proxy. | Config de nginx. | `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for` y `TRUSTED_PROXY_IPS=127.0.0.1,::1` más los rangos de Cloudflare. |
| 23 | Todas las rutas autenticadas → `503 Autenticación no disponible`, o todos los devs reciben `429` a la vez con la **misma** IP resuelta (la del proxy). | `TRUSTED_PROXY_IPS` vacía con nginx en otro host (IP del proxy para todos), o `X-Forwarded-For` vacío o inválido (IP indeterminada), o cuenti-auth caído, o llave de backend rechazada. | Log `[EventConfig] trustedProxies=<n>` y `cuentiAuth: autenticación no disponible (<motivo>)`; topología. | Agregá las IP o rangos CIDR de los proxies a `TRUSTED_PROXY_IPS` ([4.3](#43-cómo-se-resuelve-la-ip-del-cliente)); revisá la llave de backend ([5.1](#51-cómo-se-autentica-una-llamada-de-un-sistema)). |
| 24 | `register` → `422` con `motivo: "La URL de entrega no está permitida"`. | Host loopback (`localhost`), IP del propio host, link-local, metadata, IPv4 embebida, URL con usuario/contraseña, o fuera de `DELIVERY_ALLOWED_HOSTS`. | `getent ahosts <host>` en el host del motor. | El dev usa una URL alcanzable y permitida ([9.1](#91-a-puesta-en-producción-y-corte-de-la-autenticación-a-cuenti-auth), prerrequisito 5). |
| 25 | `register` → `503 No se pudo resolver el host de entrega, reintente más tarde`. | DNS: host inexistente (por ejemplo, la URL de ejemplo `https://tu-sistema.example/hook` copiada tal cual) o DNS caído. | `getent ahosts <host>`. | URL real o arreglar DNS. |
| 26 | `register` → `422` con `motivo: "https://… responded 401"`. | El receptor rechaza el ping (token de entrega distinto del que espera). | Log del receptor. | Alinear el token en el receptor. |
| 27 | `register` → `422` con `motivo: "Request to https://… failed (AbortError)"`. | El receptor no respondió en `WEBHOOK_REQUEST_TIMEOUT_MS`. | `curl` desde el host del motor. | Firewall o receptor lento. |
| 28 | `register` → `422` con `motivo: "Request to … failed (TypeError)"`. | Conexión rechazada, TLS inválido o red (errores de `fetch`). | `curl -v` desde el host del motor. | Certificado válido, puerto abierto. |
| 29 | `register` → `409 El nombre ya está en uso` o `409 Este sistema ya tiene registro de entrega`. | Nombre ocupado (incluidos los sistemas de la fase 1), o el `client_id` ya tiene sistema. | `db.systems.findOne({ name })`; `db.systems.findOne({ "auth.id": "<client_id>" })`. | Otro nombre, o usar el sistema existente. |
| 30 | `/systems` o `/eventos` → `429 Demasiadas solicitudes` con `Retry-After`. | cuenti-auth limitó al cliente. | Cabecera `Retry-After`. | El dev espera esos segundos; el límite no es del motor. |
| 31 | Tras el corte, clientes reciben `401 Token inválido` en `/eventos` (`motivo` `sin_credencial`). | Siguen con el formato viejo (`Authorization: Bearer ...`). | Access log. | Activar el cambio de cliente ([9.1](#91-a-puesta-en-producción-y-corte-de-la-autenticación-a-cuenti-auth), paso 6). |
| 32 | `/eventos` → `400 Configuración de suscripción inválida` tras el corte. | El body sigue llevando `system` (o un campo desconocido). | `errors` en la respuesta. | Quitar `system` del body. |
| 33 | `/systems/me*` o `/eventos` → `403 Sistema revocado`. | `status: "revoked"`. | `db.systems.findOne({ name }, { status: 1 })`. | Reactivar si corresponde ([6.6](#66-estados-del-sistema-revocar-y-reactivar)). |
| 34 | `/eventos` o `/systems/me*` → `403 Sistema sin registro de entrega`. | El `client_id` no tiene sistema: el dev no llamó a `register`, o un sistema existente no se vinculó. | `db.systems.findOne({ "auth.id": "<client_id>" })`. | El dev llama a `register`, o `migrate:auth-clients` ([6.4](#64-vincular-sistemas-existentes-migrateauth-clients)). |
| 35 | `POST /eventos` o `PATCH /eventos/estado` → `403 La empresa no corresponde al token`. | `id_empresa` distinto de la empresa del token. | El body y la empresa del token. | El dev usa el token de esa empresa. |
| 36 | Rutas autenticadas → `503 Autenticación no disponible`. | cuenti-auth caído o con timeout (`CUENTI_AUTH_TIMEOUT_MS`), llave de backend rechazada (`403 backend_no_autorizado`), respuesta mal formada, IP indeterminada o Mongo. | Log `cuentiAuth: autenticación no disponible (<motivo>)`. | Según el motivo: [5.1](#51-cómo-se-autentica-una-llamada-de-un-sistema), [4.3](#43-cómo-se-resuelve-la-ip-del-cliente), [9.10](#910-j-mongo-caído). |
| 37 | Primera activación en `/eventos` → `503 No se pudo confirmar la configuración; puede reintentar la solicitud`. | Productor no configurado (`Event producer activation service is not configured` en el log), caído o sin `{ "type": 1 }`; o Mongo. | Log `[EventConfig] company=… event=… system=…`. | Configurar `EVENT_PRODUCER_*`; reintentar. |
| 38 | Jobs en `.failed` con `x-last-error: https://… apunta a una dirección no permitida`. | La URL resuelve a una IP prohibida o del host. | `getent ahosts`. | Corregir URL o DNS y reprocesar. |
| 39 | Jobs en `.failed` con `responded 404` (u otro `4xx` permanente o `3xx`). | URL incorrecta o redirección. | `curl -i` a la URL. | El dev corrige la URL; reprocesar. |
| 40 | Log `status=skipped:system_revoked` para un sistema que debería recibir. | Estuvo revocado. | `updatedAt` del sistema. | Reactivar; los eventos de ese período no se recuperan. |
| 41 | `<Q>.delivery.<s>` crece con `consumers = 0`. | El sistema no existe en `systems` (borrado) o el motor no corre el consumer. | `db.systems.findOne({ name: '<s>' })`. | [6.10](#610-eliminar-un-sistema). |
| 42 | Un sistema recién registrado tarda en recibir. | Su consumer se registra en el siguiente refresco (`SYSTEMS_REFRESH_MS`, 30 s); los jobs esperan en su cola. | Log `consumer registered queue=…`. | Nada. |
| 43 | Entregas fallan con `Llave desconocida para la version <v>`. | Llavero sin esa versión. | Payload del slug. | Restaurar la llave ([2.7](#27-qué-pasa-si-se-pierde-cada-secreto)). |
| 44 | `413 Body demasiado grande`. | Body > 100 KB. | — | Reducir el body. |
| 45 | `pnpm start` falla en el host de producción. | `prestart` ejecuta `pnpm build` y no hay `typescript` (instalación `--prod`). | Salida de `pnpm start`. | `pnpm start:prod` o pm2 con `node dist/index.js`. |
| 46 | Un script `migrate:*` termina con `Invalid environment variables`. | Ejecutado fuera del proyecto (sin `.env`) o `.env` incompleto. | `pwd`. | `cd` al proyecto. |
| 47 | `migrate:systems` → `Ping failed for: …`. | Algún receptor no respondió `2xx`. | El origen y código en el mensaje. | Arreglar o `--skip-ping` (con cuidado). |
| 48 | `migrate:auth-clients` → `Manifest rejected, nothing written` y sale con `1`. | Manifiesto inválido, sistema inexistente o `client_id` ya vinculado. | La lista de errores. | Corregir el manifiesto ([6.4](#64-vincular-sistemas-existentes-migrateauth-clients)). |
| 49 | Log `Delivery job routed to the wrong queue: expected=<a> received=<b>`. | Reproceso manual en la cola de otro sistema. | La cola de origen. | Republicar en `<Q>.delivery.<b>`. |

---

## 12. Apéndices

### A) Referencia del API

**Administración** (`Authorization: Bearer <ADMIN_KEY>`):

| Método y ruta | Body | Éxito | Errores |
|---|---|---|---|
| `GET /admin/auth-clients` | — | `200 { clients: [{ client_id, empresas, enabled, created_at, updated_at }] }` | `401`, `429`, `503` |
| `PUT /admin/auth-clients/<client_id>` | `{ "empresas": "todas" \| "lista" }` | `200 { client_id, empresas, enabled: true }` | `400`, `401`, `429`, `503` |
| `DELETE /admin/auth-clients/<client_id>` | — | `204` | `400`, `401`, `404`, `429`, `503` |

**Sistemas**, como referencia para soporte (token de sistema y DPoP en cada llamada):

| Método y ruta | Auth | Éxito | Errores |
|---|---|---|---|
| `POST /systems/register` | cuenti-auth y `client_id` habilitado | `201 { name }` | `400`, `401`, `403`, `409`, `413`, `422`, `429`, `503` |
| `GET /systems/me` | Igual, más registro de entrega | `200 { name, status, client_id, delivery: { origin } }` | `401`, `403`, `429`, `503` |
| `PATCH /systems/me/delivery` | Igual | `204` | `400`, `401`, `403`, `422`, `429`, `503` |
| `GET /eventos[?id_empresa=]` | Igual | `200 { suscripciones: [...] }` | `400`, `401`, `403`, `429`, `503` |
| `POST /eventos` | Igual | `200` registro, o `200`/`207 { resultados }` | `400`, `401`, `403`, `404`, `429`, `503` |
| `PATCH /eventos/estado` | Igual | Igual que `POST` (`es_activo` obligatorio) | Igual |

### B) Mensajes de error del motor

**Respuestas HTTP** (`message` exacto):

| Mensaje | Código | Origen |
|---|---|---|
| `Clave de administrador inválida` | `401` | `/admin` |
| `Demasiados intentos fallidos` | `429` | `/admin` |
| `Autenticación no disponible` | `503` | `/admin` (clave o IP), y `/systems` y `/eventos` (cuenti-auth, llave de backend, IP o Mongo) |
| `client_id inválido` | `400` | `/admin/auth-clients/<client_id>` |
| `Cuerpo inválido: se espera { empresas: "todas" \| "lista" }` | `400` | `PUT /admin/auth-clients/<client_id>` |
| `client_id no encontrado` | `404` | `DELETE /admin/auth-clients/<client_id>` |
| `No se pudo completar la operación sobre auth_clients` | `503` | `/admin/auth-clients` |
| `No se pudo procesar la solicitud` | `503` | `/systems` (error inesperado) |
| `Body inválido` | `400` | JSON roto o schema estricto |
| `Body demasiado grande` | `413` | Body > 100 KB |
| `No encontrado` | `404` | Ruta inexistente (incluye `/admin/<otra>`) |
| `Error interno` | `500` | Error no atrapado |
| `Token inválido` (con `motivo`) | `401` | `/systems`, `/eventos` |
| `Credencial ambigua` (con `motivo`) | `401` | `/systems`, `/eventos` |
| `Acceso denegado` (con `motivo`) | `403` | `/systems`, `/eventos` (cuenti-auth rechazó el origen) |
| `Sistema no habilitado en el motor` | `403` | `/systems`, `/eventos` |
| `Sistema sin registro de entrega` | `403` | `/systems/me*`, `/eventos` |
| `Sistema revocado` | `403` | `/systems/me*`, `/eventos` |
| `La empresa no corresponde al token` | `403` | `/eventos` |
| `Demasiadas solicitudes` (con `Retry-After`) | `429` | `/systems`, `/eventos` |
| `El nombre ya está en uso` | `409` | `register` |
| `Este sistema ya tiene registro de entrega` | `409` | `register` |
| `No se pudo verificar el sistema de entrega` (con `motivo`) | `422` | `register`, `PATCH /systems/me/delivery` |
| `No se pudo resolver el host de entrega, reintente más tarde` | `503` | `register`, `PATCH /systems/me/delivery` |
| `Configuración de suscripción inválida` (con `errors`) | `400` | `/eventos` |
| `id_empresa debe ser un número positivo` | `400` | `GET /eventos` |
| `No se pudieron consultar las suscripciones` | `503` | `GET /eventos` |
| `La suscripción no existe` | `404` | `/eventos` (desactivar inexistente) |
| `No se pudo confirmar la configuración; puede reintentar la solicitud` | `503` | `/eventos` |

**Valores de `motivo` en el `422`:** `La URL de entrega no está permitida`; `<origen> responded <código>`; `Request to <origen> failed (<ErrorName>)`.

**Errores de entrega** (en `x-last-error`, `event_deliveries.last_error` y el log `error=`):

| Mensaje | Tipo |
|---|---|
| `<origen> responded <código>` | Reintentable (`401`, `403`, `408`, `429`, `5xx`) o permanente (otros `4xx`, `3xx`) |
| `Request to <origen> failed (<ErrorName>)` | Reintentable |
| `URL de entrega inválida` | Permanente |
| `URL de entrega con protocolo no permitido` | Permanente |
| `URL de entrega con credenciales no permitida` | Permanente |
| `<origen> no está en la lista de hosts permitidos` | Permanente |
| `<origen> apunta a una dirección no permitida` | Permanente |
| `<origen> no se pudo resolver` | Reintentable |
| `Delivery <clave> is owned by another worker` | Reintentable (`busy`) |
| `Llave desconocida para la version <v>` | Reintentable |
| `Delivery lease lost` / `Delivery lease lost before completion` | Reintentable |

**Logs del motor** relevantes para el administrador:

| Línea | Significado |
|---|---|
| `[App] Arranque abortado por fallo de conexión:` | `verifyConnections` falló; sale con `1`. |
| `[Health] Timeout (30000ms) esperando <servicio>` | Servicio no respondió en 30 s. |
| `Error fetching pass:` | Fallo de pass-manager. |
| `[DeliveryConsumers] refresh failed: <mensaje>` | No se pudo listar `systems` o registrar un consumer (se reintenta). |
| `[DeliveryConsumers] WARN invalid system name skipped: <nombre>` | Documento de `systems` con nombre inválido. |
| `[RabbitMQ] Recovery handoff failed; retaining original message` | No se pudo publicar en `.retry`/`.failed`; el original vuelve a la cola. |
| `[RabbitMQ] Unsafe queue flags detected. Forcing durable=true, exclusive=false and autoDelete=false.` | Configuración de colas insegura corregida. |
| `[Deliverer] Cannot release delivery lease <Error>` | No se pudo liberar el claim tras un fallo. |
| `[Loader] Pending rows retained for retry` | Ciclo del loader fallido; filas intactas. |
| `[Consumer] Sin suscripciones activas id=… id_empresa=… event=…` | Evento sin destinos (normal). |
| `[Consumer] Fallos en batch:` | Eventos del lote que fallaron (el lote va a `.retry`). |
| `app: error inesperado (<Error>)` / `systemRoutes: error inesperado (<Error>)` | Error interno del API. |
| `cuentiAuth: autenticación no disponible (<motivo>)` | Las rutas autenticadas respondieron `503` (cuenti-auth, llave de backend, respuesta malformada o error de red). |
| `[EventConfig] trustedProxies=<n>` | Cantidad de IP en `TRUSTED_PROXY_IPS` al arrancar. |

### C) Checklists

**Pre-producción**

- [ ] TLS en nginx; redirección `80` → `443`.
- [ ] `proxy_pass` a `127.0.0.1:<PORT>`; `X-Forwarded-For` = `$proxy_add_x_forwarded_for`; `client_max_body_size 1m`; `proxy_read_timeout` ≥ 30 s.
- [ ] Puerto `<PORT>` cerrado desde fuera (`nc -vz` desde otro host falla).
- [ ] `TRUSTED_PROXY_IPS` con los proxies (IPs o rangos CIDR); `X-Forwarded-For` agregado, no sobrescrito; prueba del paso 5 de [4.9](#49-pruebas-de-verificación-del-perímetro) superada.
- [ ] `CUENTI_AUTH_URL` y `CUENTI_AUTH_PUBLIC_ORIGIN` definidas (el origen es el que usan los clientes).
- [ ] `TECHNICAL_TOKEN`, `BASE_URL`, `ENVIRONMENT_CODE` definidos explícitamente.
- [ ] Token técnico con lectura sobre `SLUG_DATABASE`, `SLUG_QUEUE_CONNECTOR`, `SLUG_FIELD_ENCRYPTION`, `SLUG_ADMIN_API_KEY` y, si `CUENTI_BACKEND_KEY` está vacía, `SLUG_CUENTI_BACKEND_KEY`.
- [ ] Llavero válido (formato plano, 32 bytes por llave) y respaldado.
- [ ] Clave admin creada y guardada en el gestor del equipo.
- [ ] `LOCAL_SECRETS_FILE` vacía; pm2 con `--env production`.
- [ ] URLs de entrega revisadas contra la guarda.
- [ ] `client_id` de cada sistema recibidos de la plataforma, vinculados (`migrate:auth-clients`) y habilitados.
- [ ] Backup de Mongo reciente.

**Post-despliegue**

- [ ] Log hasta `[Health] MySQL, RabbitMQ, MongoDB y clave de cifrado listos.`
- [ ] `consumer registered` para cada sistema.
- [ ] `GET /admin/auth-clients` → `200`.
- [ ] Pruebas de perímetro ([4.9](#49-pruebas-de-verificación-del-perímetro)) correctas, incluida la de cabeceras falsificadas.
- [ ] `status=sent` para los sistemas activos; `.failed` sin crecer.
- [ ] Tabla `cola_eventos_erp` drenándose.
- [ ] Clientes pasados a cuenti-auth sin `401` ni `403`.

**Mensual**

- [ ] `client_id` habilitados sin sistema registrado o sin uso: revisar y deshabilitar ([6.11](#611-consultas-mongosh-útiles)).
- [ ] Sistemas sin uso o revocados: revisar.
- [ ] Profundidad de todas las `.failed`; reprocesar o documentar.
- [ ] Tamaño de `event_deliveries` (crece sin TTL).
- [ ] Prueba de restauración de un backup (incluido el llavero).
- [ ] Revisión de `401` en `/admin/auth-clients` y de `503` en `/systems` y `/eventos` en el access log.
- [ ] Versiones de llave en uso (`delivery.token.v`).

### D) Glosario

| Término | Definición |
|---|---|
| Sistema | Destino de eventos registrado en `systems`, identificado por `name`. |
| cuenti-auth | Servicio de identidad. Emite los tokens de sistema y valida cada petición (`/validar`). |
| Token de sistema | Token interno de cuenti-auth que el sistema envía al motor, con una prueba DPoP por petición. |
| `client_id` | Identificador de un sistema en cuenti-auth; el motor lo habilita en `auth_clients` y lo vincula a un sistema (`systems.auth`). |
| Token de entrega | Lo envía el motor al receptor del sistema en cada `POST`. Cifrado en Mongo. |
| Clave de administrador | Secreto para `/admin/auth-clients`; slug `SLUG_ADMIN_API_KEY`. |
| Llave de backend | `cab_...`; identifica al motor ante cuenti-auth; variable `CUENTI_BACKEND_KEY` o, si está vacía, slug `SLUG_CUENTI_BACKEND_KEY`. |
| Llavero | Conjunto de llaves AES por versión (`current` + `key_<v>`) para cifrar tokens de entrega. |
| Suscripción | `id_empresa` + `evento` + `system`, con `es_activo`. |
| Lote | Mensaje de `<Q>` con varios eventos de MySQL. |
| Job de entrega | Mensaje `{ version: 2, event, payload, system }` en `<Q>.delivery.<sistema>`. |
| Clave de entrega | `<ENVIRONMENT_CODE>:erp:<id_empresa>:<id_evento>:<sistema>`; `_id` de `event_deliveries` e `Idempotency-Key`. |
| Claim / lease | Reserva de una entrega por un worker durante `DELIVERY_LEASE_MS`. |
| Ping | `POST` con `X-Delivery-Type: ping` y body `{}` para verificar URL y token. |
| Guarda anti-SSRF | Validación de la URL de entrega contra direcciones internas o propias. |
| `.retry` / `.failed` | Colas de reintento y de fallidos de cada cola. |
| Revocar | `status: "revoked"`: el sistema recibe `403` en sus rutas y sus entregas se omiten. |

### E) Ejemplos copiables

**mongosh**

```javascript
// Conectar: mongosh "$MONGODB_URI"

// Estado general
db.systems.countDocuments()
db.systems.countDocuments({ status: 'revoked' })
db.auth_clients.countDocuments({ enabled: true })
db.event_subscriptions.countDocuments({ es_activo: true })

// Un sistema, sin secretos
db.systems.findOne({ name: 'mi-sistema' }, { _id: 0, 'delivery.token.iv': 0, 'delivery.token.tag': 0, 'delivery.token.data': 0 })

// Revocar / reactivar
db.systems.updateOne({ name: 'mi-sistema' }, { $set: { status: 'revoked', updatedAt: new Date() } })
db.systems.updateOne({ name: 'mi-sistema' }, { $set: { status: 'active', updatedAt: new Date() } })

// Deshabilitar un client_id a mano (preferí DELETE /admin/auth-clients/<client_id>)
db.auth_clients.updateOne({ clientId: '<client_id>' }, { $set: { enabled: false, updatedAt: new Date() } })

// Exportar y desactivar suscripciones activas de un sistema
const activas = db.event_subscriptions.find({ system: 'mi-sistema', es_activo: true }, { _id: 0, id_empresa: 1, evento: 1 }).toArray()
printjson(activas)
db.event_subscriptions.updateMany({ system: 'mi-sistema', es_activo: true }, { $set: { es_activo: false, updated_at: new Date() } })

// Reactivar exactamente las exportadas
activas.forEach((s) => db.event_subscriptions.updateOne({ system: 'mi-sistema', id_empresa: s.id_empresa, evento: s.evento }, { $set: { es_activo: true, updated_at: new Date() } }))

// Estado de las entregas de un evento concreto para todos los sistemas
db.event_deliveries.find({ _id: /^PROD:erp:123:987654:/ })
```

(En el último ejemplo, `PROD` es el valor de `ENVIRONMENT_CODE`, `123` la empresa y `987654` el `id` del evento.)

**curl**

```bash
BASE=https://engine.example.com
read -rs ADMIN_KEY

# Habilitar y listar client_id
curl -s -X PUT "$BASE/admin/auth-clients/<client_id>" -H "Authorization: Bearer $ADMIN_KEY" -H 'Content-Type: application/json' -d '{ "empresas": "lista" }' | jq .
curl -s "$BASE/admin/auth-clients" -H "Authorization: Bearer $ADMIN_KEY" | jq .

unset ADMIN_KEY
```

---

## Cierre: cómo reportar un incidente

Reuní esto **sin secretos** (nunca claves, tokens, pruebas DPoP, `.env`, payloads de pass-manager, URLs de entrega completas ni el contenido de `delivery.token`):

| Dato | Ejemplo |
|---|---|
| Hora de inicio y fin (con zona horaria) | `2026-10-26 14:05–14:40 -05:00` |
| Impacto | "Entregas a `mobile` en `.failed`; el resto normal." |
| Versión desplegada | `git rev-parse --short HEAD` del despliegue. |
| Instancias afectadas | Hosts y `pm2 status`. |
| Extracto de logs | Líneas `[Health]`, `[Deliverer] … status=failed:…`, con IDs de evento y empresa, sin cabeceras. |
| Colas | Profundidad de `<Q>`, `.retry`, `.failed` y de las colas de entrega afectadas. |
| Respuestas HTTP | Código y `message` exactos. |
| Cambios recientes | Despliegues, rotaciones, cambios de nginx, de `auth_clients` o de `systems`. |
| Acciones tomadas | Con hora: revocaciones, reinicios, reprocesos. |
| Estado actual y siguiente paso | — |

Si sospechás un compromiso (credencial de un sistema, clave admin, llave de backend o llavero filtrados), tratalo primero con los runbooks [9.4](#94-d-rotar-la-clave-de-administrador), [9.5](#95-e-rotar-el-llavero-de-cifrado), [9.6](#96-f-credencial-de-un-sistema-filtrada) o [9.7](#97-g-sistema-comprometido-o-abusivo) y después reportá.
