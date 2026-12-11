# Guía del desarrollador: integrar un sistema con el motor de eventos

> Contrato de entregas: **v1** (`X-Contract-Version: 1`).
> ¿Primera vez? Empezá por [solicitar-integracion.md](solicitar-integracion.md): cómo solicitar e implementar una integración con cuenti-auth. Esta guía es la referencia que sigue después.
>
> Esta guía describe el comportamiento del motor tal como está implementado hoy. Los valores marcados "por defecto" los puede cambiar el administrador del motor; si dependés de alguno, confirmalo con él.

## Índice

- [0. Portada](#0-portada)
- [1. Conceptos y glosario](#1-conceptos-y-glosario)
- [2. Visión general del flujo](#2-visión-general-del-flujo)
- [3. Antes de empezar](#3-antes-de-empezar)
  - [3.1 Alta y habilitación del sistema](#31-alta-y-habilitación-del-sistema)
  - [3.2 TLS](#32-tls)
  - [3.3 Tu receptor](#33-tu-receptor)
  - [3.4 Qué URL de entrega se acepta](#34-qué-url-de-entrega-se-acepta)
  - [3.5 Tamaños y tiempos](#35-tamaños-y-tiempos)
- [4. Autenticación](#4-autenticación)
- [5. Registro del sistema](#5-registro-del-sistema)
- [6. Gestión de la cuenta](#6-gestión-de-la-cuenta)
- [7. Suscripciones a eventos](#7-suscripciones-a-eventos)
- [8. Recibir entregas](#8-recibir-entregas)
- [9. Tabla maestra de errores](#9-tabla-maestra-de-errores)
- [10. Límites y cuotas](#10-límites-y-cuotas)
- [11. Escenarios y preguntas frecuentes](#11-escenarios-y-preguntas-frecuentes)
- [12. Puesta en marcha y recetas de prueba](#12-puesta-en-marcha-y-recetas-de-prueba)
- [13. Apéndices](#13-apéndices)
  - [Apéndice A. Referencia rápida de endpoints](#apéndice-a-referencia-rápida-de-endpoints)
  - [Apéndice B. Esquemas JSON](#apéndice-b-esquemas-json)
  - [Apéndice C. Historial y compatibilidad](#apéndice-c-historial-y-compatibilidad)
- [14. Dónde pedir ayuda](#14-dónde-pedir-ayuda)

---

## 0. Portada

### Qué es esta guía

Es la referencia completa para quien desarrolla un **sistema destino**: un servicio que recibe eventos del motor por webhook. Explica cómo autenticarte con cuenti-auth, cómo registrar tu sistema, cómo cambiar tu entrega, cómo activar y desactivar suscripciones a eventos y cómo construir un receptor que cumpla el contrato de entregas v1.

### A quién va dirigida

A desarrolladores que conocen HTTP y JSON pero no conocen el funcionamiento interno del motor. No necesitás saber nada de su base de datos, de sus colas ni de su infraestructura: todo lo que te afecta está acá.

### Convenciones

| Elemento | Valor que usa esta guía |
|---|---|
| URL base del motor | `https://engine.example.com` (la URL real te la da el administrador del motor) |
| Token de sistema | `<token de sistema>` (de cuenti-auth) |
| Prueba DPoP | `<prueba DPoP de esta petición>` |
| URL de tu receptor | `https://tu-sistema.example/hooks/eventos` |
| Token de entrega | `tu-token-de-entrega` |
| Nombre de sistema | `mi-sistema` |
| IP de ejemplo | `203.0.113.10` (IPv4) y `2001:db8::10` (IPv6), rangos reservados para documentación |

Los mensajes de error se citan **textualmente**, tal como los devuelve el motor (en español, con tildes).

### Cómo leerla

- Si es tu primera integración, leé antes [solicitar-integracion.md](solicitar-integracion.md) (cómo pedir el alta y qué tenés que implementar) y después seguí el orden: secciones 1 a 8 y después la checklist de la [sección 12](#12-puesta-en-marcha-y-recetas-de-prueba).
- Si ya estás integrado y algo falla, andá directo a la [tabla maestra de errores](#9-tabla-maestra-de-errores) o a los [escenarios](#11-escenarios-y-preguntas-frecuentes).

### El recorrido completo en 10 líneas

1. La plataforma registra tu sistema en **cuenti-auth** (tipo *sistema*) y te da su `client_id`.
2. El administrador del motor habilita ese `client_id` con `PUT /admin/auth-clients/<client_id>`.
3. Levantá un receptor HTTP(S) que responda `2xx` a un `POST`.
4. Pedí tu **token de sistema** a cuenti-auth y firmá una **prueba DPoP** por cada petición al motor.
5. Registrá tu sistema con `POST /systems/register` (`name` y `delivery`: URL y token de entrega; `is_cache` solo si el administrador te indicó el flujo de caché).
6. El motor hace un *ping* a tu receptor; si responde `2xx`, crea el sistema y responde `201 { "name" }`.
7. Activá los eventos que te interesan con `POST /eventos`, para la empresa de tu token (`id_empresa`).
8. El motor te entrega cada evento con un `POST` a tu receptor, con tu token de entrega en `Authorization: Bearer`.
9. Respondé `2xx` rápido y deduplicá con `Idempotency-Key`: la entrega es "al menos una vez".
10. Cambiá la URL o el token de entrega con `PATCH /systems/me/delivery`, sin corte.

---

## 1. Conceptos y glosario

| Término | Qué es |
|---|---|
| **Motor** | El servicio que lee eventos del origen (el ERP) y los entrega a los sistemas suscritos. Expone el API HTTP de esta guía. |
| **cuenti-auth** | El servicio de identidad de la plataforma. Emite tu token de sistema y valida cada petición que llega al motor. El motor no emite ni guarda tus tokens de sistema. |
| **Sistema** | Tu integración, identificada por un **nombre** único e inmutable (por ejemplo `mi-sistema`) y por tu `client_id` de cuenti-auth. Tiene una URL de entrega y un token de entrega. |
| **Estado del sistema** | `active` (normal) o `revoked` (revocado por el equipo del motor). Un sistema revocado no puede usar el API ni recibe entregas. |
| **Evento** | Algo que ocurrió en el origen, identificado por su tipo (`evento`, por ejemplo `payment_create`). El nombre es texto libre; tiene que coincidir exactamente con el tipo que emite el origen. |
| **Empresa (`id_empresa`)** | Identificador numérico positivo de la empresa en el origen. Las suscripciones son por empresa. En el body de las entregas viaja como `id_company`. Tu token de sistema trae una empresa y el motor exige que coincida. |
| **Suscripción** | La combinación `id_empresa + evento + sistema`, con un estado `es_activo` (`true`/`false`). Solo existen suscripciones de tu sistema para vos: no ves ni tocás las de otros. |
| **Token de sistema** | Credencial **tuya hacia el motor**. Es un token de sistema interno de cuenti-auth. Se envía en `X-Autorizacion-Sistema-Interno` (o en `Authorization: DPoP <token>`) junto con una prueba DPoP. |
| **Prueba DPoP** | Firma que demuestra que tenés la clave del token. Es de un solo uso: se genera una nueva por cada petición y va en el header `DPoP`. |
| **`client_id`** | Identificador de tu sistema en cuenti-auth. El administrador del motor lo habilita; el motor lo asocia con tu registro de entrega. |
| **Token de entrega** | Credencial **del motor hacia tu receptor**. La elegís vos al registrarte. El motor la envía en `Authorization: Bearer <token de entrega>` en cada entrega y en cada ping, para que tu receptor sepa que la petición viene del motor. |
| **Ping** | `POST` de verificación que el motor envía a tu receptor al registrarte y al cambiar la URL o el token de entrega. Lleva `X-Delivery-Type: ping` y body `{}`. Solo se guarda el cambio si respondés `2xx`. |
| **Entrega** | `POST` que el motor hace a tu receptor con un evento. Lleva `X-Delivery-Type: event`. |
| **Intento** | Cada envío de una misma entrega. El primero es el 1; los siguientes son reintentos. |
| **Cola de fallidos (`.failed`)** | Donde queda una entrega cuando falla de forma permanente o agota los reintentos. No se reenvía sola: un operador del motor decide si reprocesarla. |
| **Contrato v1** | El formato único de las peticiones que el motor envía a los receptores: método, headers, body, ping y clasificación de respuestas. Ver [sección 8](#8-recibir-entregas). |

### Token de sistema vs. token de entrega

Son dos secretos distintos que viajan en sentidos opuestos. No los confundas:

| | Token de sistema | Token de entrega |
|---|---|---|
| Dirección | Tu código → motor | Motor → tu receptor |
| Quién lo emite | cuenti-auth | Vos |
| Formato | El que defina cuenti-auth, más una prueba DPoP por petición | Texto libre de 1 a 4096 caracteres |
| Dónde viaja | `X-Autorizacion-Sistema-Interno` (o `Authorization: DPoP`) y `DPoP`, en tus llamadas al API | Header `Authorization: Bearer <token>` de las entregas y pings |
| Cómo se renueva | Lo pedís de nuevo a cuenti-auth | `PATCH /systems/me/delivery` |
| Se puede volver a ver | No aplica al motor: el motor no lo guarda | No (el motor nunca lo devuelve) |

---

## 2. Visión general del flujo

```mermaid
flowchart TD
    A["Plataforma: alta en cuenti-auth y client_id"] --> A2["Administrador: PUT /admin/auth-clients/client_id"]
    A2 --> B["Levantar tu receptor HTTP(S)"]
    B --> C["POST /systems/register con token de sistema y DPoP"]
    C --> D{"Ping a tu receptor responde 2xx?"}
    D -- No --> E["422: corregí URL o receptor y reintentá"]
    E --> C
    D -- Sí --> F["201: sistema creado"]
    F --> G["POST /eventos: activar suscripciones"]
    G --> H["El origen emite eventos"]
    H --> I["El motor hace POST a tu receptor"]
    I --> J{"Tu respuesta"}
    J -- 2xx --> K["Entrega completada"]
    J -- "401, 403, 408, 429, 5xx, timeout o error de red" --> L["Reintento cada 30 s por defecto"]
    L --> I
    J -- "Otro 4xx o 3xx" --> M["Cola de fallidos"]
    L -- "Reintentos agotados" --> M
    F --> N["Cambiar entrega sin corte"]
    N --> P["PATCH /systems/me/delivery"]
```

Cada llamada al API atraviesa estos controles, en este orden. Conocerlo te ayuda a interpretar qué error aparece primero:

| Orden | Control | Si falla |
|---|---|---|
| 1 | Lectura del body JSON (máx. 100 KB) | `400` `Body inválido` o `413` `Body demasiado grande` |
| 2 | Ruta | `404` `No encontrado` si la ruta o el método no existen |
| 3 | Credencial: forma del token y del header `DPoP` | `401` `Token inválido` o `Credencial ambigua` |
| 4 | IP del cliente y validación en cuenti-auth | `401`, `403` `Acceso denegado`, `429` `Demasiadas solicitudes` (con `Retry-After`), `503` `Autenticación no disponible` |
| 5 | Habilitación de tu `client_id` en el motor | `403` `Sistema no habilitado en el motor` |
| 6 | Registro de entrega (todas las rutas menos `register`) | `403` `Sistema sin registro de entrega` o `Sistema revocado` |
| 7 | Validación del body de la ruta | `400` |
| 8 | Empresa del body contra la del token (`/eventos`) | `403` `La empresa no corresponde al token` |
| 9 | Lógica de la operación | `404`, `409`, `422`, `503`, según la ruta |

Consecuencias prácticas:

- El control de acceso es tu token de sistema con su prueba DPoP, validado por cuenti-auth, más la habilitación de tu `client_id` en el motor. Los chequeos de salud `GET /health` y `GET /ready` no llevan autenticación (solo devuelven estado) y las rutas `/admin` son del administrador y se protegen con su clave.
- Un fallo interno inesperado fuera de las rutas de esta guía responde `500` `{"message":"Error interno"}`.
- Un JSON mal formado responde `400` antes de mirar tu token.
- El motor no tiene límite de intentos propio para estas rutas: el que existe es el de cuenti-auth (`429` con `Retry-After`).

---

## 3. Antes de empezar

### 3.1 Alta y habilitación del sistema

Para usar el API necesitás dos cosas que no controlás vos:

1. **Alta en cuenti-auth.** La plataforma registra tu sistema como cliente de tipo *sistema* y te da su `client_id`. Tu código pide el token a cuenti-auth con una aserción de cliente firmada (ES256) y firma una prueba DPoP por cada petición. El detalle está en la documentación pública: <https://cuenti.github.io/cuenti-auth-docs/>.
2. **Habilitación en el motor.** Escribile al administrador del motor y pasale tu `client_id`. Él lo habilita con `PUT /admin/auth-clients/<client_id>`. Sin esto, todas tus llamadas responden `403` `Sistema no habilitado en el motor`.

Los pasos para pedir el alta y qué implementar están en [solicitar-integracion.md](solicitar-integracion.md).

Después registrás tu sistema vos mismo con `POST /systems/register` ([sección 5](#5-registro-del-sistema)).

Para cortarte el acceso, el administrador deshabilita tu `client_id`: tus llamadas responden `403` de inmediato. Tus colas y suscripciones no se tocan.

### 3.2 TLS

- **API del motor.** Tu token de sistema y tu prueba DPoP viajan en los headers de cada llamada. Usá siempre la URL `https://` que te dé el administrador. Si solo te dan una URL `http://`, tus credenciales viajan en claro: avisale y tratá esas credenciales como expuestas en cualquier red no confiable.
- **Tu receptor.** El motor acepta URLs `http://` y `https://`. Usá `https://`: tu token de entrega viaja en el header `Authorization`. El certificado tiene que ser válido para el motor (cadena de confianza estándar); con un certificado inválido o autofirmado la conexión falla y el ping responde `422` (ver [5.6](#56-el-ping-de-verificación)).

### 3.3 Tu receptor

Antes de registrarte necesitás un receptor funcionando, porque el registro hace un ping y solo se completa si respondés `2xx`. Requisitos mínimos:

1. Acepta `POST` en la URL que vas a registrar, con `Content-Type: application/json`.
2. Es alcanzable **desde el motor** (no desde tu máquina): DNS resoluble, firewall abierto hacia el motor.
3. Responde `2xx` al ping (`X-Delivery-Type: ping`, body `{}`) sin procesar nada.
4. Responde en menos de 20 segundos (por defecto).
5. Valida el header `Authorization: Bearer <tu token de entrega>`.
6. No redirige: un `3xx` cuenta como fallo. Registrá la URL final.

### 3.4 Qué URL de entrega se acepta

El motor comprueba la URL al registrarte, al cambiarla con `PATCH /systems/me/delivery`, antes de cada ping y **antes de cada entrega**, contra las IP a las que resuelve el host en ese momento.

**Formato:**

| Regla | Detalle |
|---|---|
| Protocolo | Solo `http:` o `https:` |
| Longitud | Máximo 2048 caracteres |
| Credenciales en la URL | Prohibidas (`https://usuario:clave@host/...` se rechaza) |
| Puerto | Cualquiera |
| Host | Nombre DNS, IPv4 o IPv6 entre corchetes (`https://[2001:db8::10]/hooks`) |
| Lista de hosts permitidos | Si el administrador configuró una, solo valen esos nombres de host (comparación exacta, sin distinguir mayúsculas, sin puerto). Por defecto no hay lista. Preguntale si aplica. |

**Direcciones rechazadas** (el host, o cualquiera de las IP a las que resuelve):

| Tipo | Rangos |
|---|---|
| Loopback y "esta red" | `127.0.0.0/8`, `0.0.0.0/8`, `::1`, `::` |
| Link-local (incluye metadata de nube) | `169.254.0.0/16` (incluye `169.254.169.254`), `fe80::/10` |
| Metadata de nube específica | `100.100.100.200`, `fd00:ec2::254` |
| Multicast y reservadas | `224.0.0.0` en adelante (incluye `255.255.255.255`), `ff00::/8` |
| IPv4 prohibida dentro de IPv6 | IPv4 mapeada (`::ffff:127.0.0.1`), IPv4 traducida (`::ffff:0:0:0/96`), NAT64 `64:ff9b::/96` con IPv4 prohibida, 6to4 `2002::/16` con IPv4 prohibida |
| Rangos IPv6 bloqueados enteros | IPv4-compatible `::/96`, NAT64 local `64:ff9b:1::/48` |
| El propio motor | Cualquier dirección de las interfaces de red del motor |
| No interpretable | Una dirección resuelta que no se puede clasificar |

Un receptor en el mismo host que el motor no se admite. Un nombre como `localhost` se rechaza porque resuelve a loopback. Si el host resuelve a varias IP, alcanza con que **una** esté prohibida para rechazar la URL.

**Direcciones permitidas** (además de las públicas):

| Tipo | Rangos |
|---|---|
| Privadas RFC 1918 | `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16` |
| CGNAT | `100.64.0.0/10` (salvo `100.100.100.200`) |
| ULA IPv6 | `fc00::/7` (salvo `fd00:ec2::254`) |

**Qué respuesta da cada problema:**

| Situación | Al registrarte o con `PATCH /systems/me/delivery` | Durante una entrega |
|---|---|---|
| URL con protocolo distinto de http/https o mal formada | `400` `Body inválido` (falla la validación del body) | No aplica |
| Host o IP rechazada, credenciales en la URL, host fuera de la lista | `422` con `motivo` `La URL de entrega no está permitida` | Fallo permanente: la entrega va a la cola de fallidos |
| El DNS no resuelve | `503` `No se pudo resolver el host de entrega, reintente más tarde` | Fallo reintentable |

### 3.5 Tamaños y tiempos

| Concepto | Valor |
|---|---|
| Body máximo de tus llamadas al API | 100 KB; más grande responde `413` |
| Timeout del motor hacia tu receptor (ping y entregas) | 20 s por defecto, igual para todos los sistemas |
| Tamaño del body de una entrega | Depende del evento; el motor no le impone un límite propio (no verificado: tamaño máximo real de los eventos del origen) |

---

## 4. Autenticación

### 4.1 Credencial y uso

Cada llamada a `/systems/*` y `/eventos` lleva **un token de sistema de cuenti-auth y una prueba DPoP**. Hay dos formas válidas; usá una sola:

| Forma | Headers |
|---|---|
| Header propio | `X-Autorizacion-Sistema-Interno: <token>` y `DPoP: <prueba>` |
| Esquema DPoP | `Authorization: DPoP <token>` y `DPoP: <prueba>` |

- En producción, cuenti-auth está en `https://cta.cuenti.co/cuenti-auth` y el motor en `https://event-engine.cuenti.co`. La prueba DPoP se firma para la URL pública del motor.
- Cómo obtener el token (aserción de cliente ES256 a `POST /token`) y cómo firmar la prueba está en la documentación de cuenti-auth: <https://cuenti.github.io/cuenti-auth-docs/>. Esta guía no lo repite. El paso a paso para un equipo nuevo está en [solicitar-integracion.md](solicitar-integracion.md).
- La prueba DPoP es de un solo uso: **generá una nueva por cada petición**, también en los reintentos.
- Solo se acepta el tipo de credencial *sistema*. Un token de usuario, de integración o de caja responde `401` con `motivo` `tipo`.
- Las rutas que lo exigen: `POST /systems/register`, `GET /systems/me`, `PATCH /systems/me/delivery`, `POST /eventos`, `PATCH /eventos/estado` y `GET /eventos`.
- El sistema se deduce del token. Nunca mandes el nombre del sistema en el body.
- Tu cuenta tiene una sola empresa por token: el `id_empresa` de `/eventos` tiene que ser el de tu token ([7.1](#71-modelo)).

### 4.2 Qué comprueba el motor

1. Que la credencial tenga una de las dos formas válidas, sin mezclarlas y con el header `DPoP`. Si no, responde `401` sin consultar a cuenti-auth.
2. Que se pueda determinar tu IP. El motor la envía a cuenti-auth junto con la petición. Si no puede determinarla, responde `503` ([4.4](#44-ip-del-cliente)).
3. Que cuenti-auth valide el token y la prueba y devuelva tu `client_id` y tu empresa.
4. Que tu `client_id` esté habilitado en el motor. Si no, `403` `Sistema no habilitado en el motor`.
5. En todas las rutas menos `register`: que tu `client_id` tenga un registro de entrega y no esté revocado.

Las respuestas de cuenti-auth nunca se guardan en caché: cada petición se valida de nuevo.

### 4.3 Qué responde el motor ante un problema de autenticación

| Situación | Código | Body |
|---|---|---|
| No hay credencial, o usaste `Authorization` con otro esquema (por ejemplo `Bearer`), o `X-Cuenti-Integracion` | `401` | `{"message":"Token inválido","motivo":"sin_credencial"}` |
| Falta el header `DPoP` | `401` | `{"message":"Token inválido","motivo":"dpop"}` |
| Mandaste las dos formas a la vez | `401` | `{"message":"Credencial ambigua","motivo":"ambigua"}` |
| El token no es de tipo *sistema* | `401` | `{"message":"Token inválido","motivo":"tipo"}` |
| cuenti-auth rechaza el token o la prueba | `401` | `{"message":"Token inválido","motivo":"<motivo de cuenti-auth>"}`. Si cuenti-auth no informa un motivo válido, `motivo` vale `invalida`. |
| cuenti-auth rechaza la petición por su origen | `403` | `{"message":"Acceso denegado","motivo":"csrf"}` o `"origen_no_permitido"` |
| Tu `client_id` no está habilitado en el motor | `403` | `{"message":"Sistema no habilitado en el motor"}` |
| Tu `client_id` no tiene registro de entrega (rutas distintas de `register`) | `403` | `{"message":"Sistema sin registro de entrega"}` |
| Sistema revocado | `403` | `{"message":"Sistema revocado"}` |
| cuenti-auth te limitó por frecuencia | `429` | `{"message":"Demasiadas solicitudes"}` con el header `Retry-After` |
| Falla cuenti-auth, o el motor no pudo validar, o no se pudo determinar tu IP | `503` | `{"message":"Autenticación no disponible"}` |

- `429`: esperá los segundos de `Retry-After` antes de reintentar.
- `503`: es reintentable, con una prueba DPoP nueva.
- Un `503` también aparece si el motor mismo tiene un problema con cuenti-auth (por ejemplo, su llave de backend). No es culpa de tu credencial: avisá al administrador si persiste.

### 4.4 IP del cliente

El motor le informa a cuenti-auth desde qué IP llamás. La resuelve de forma estricta:

- Si el motor te ve conectado directo, usa la IP del socket e ignora `X-Forwarded-For` y `X-Real-IP`.
- Si hay un proxy de confianza delante, toma la IP de `X-Forwarded-For` que puso ese proxy (de derecha a izquierda, saltando solo los proxies de confianza).
- Si no puede determinarla, responde `503` `Autenticación no disponible`.

No necesitás hacer nada. Mandar tus propias cabeceras `X-Forwarded-For` no cambia tu IP. Si recibís `503` de forma permanente en todas las rutas, pedile al administrador que revise la configuración de proxies (`TRUSTED_PROXY_IPS`).

### 4.5 Cómo guardarlo

- Guardá la clave privada con la que firmás en un gestor de secretos, nunca en el repositorio ni en logs.
- No compartas credenciales entre entornos: usá un `client_id` y un sistema por entorno (ver [escenario 11.14](#11-escenarios-y-preguntas-frecuentes)).
- No registres en logs el token, la prueba DPoP ni el header `Authorization`.

---

## 5. Registro del sistema

### 5.1 Resumen

| | |
|---|---|
| Método y ruta | `POST /systems/register` |
| Autenticación | Token de sistema y prueba DPoP ([4.1](#41-credencial-y-uso)). Tu `client_id` tiene que estar habilitado. |
| Límite | El de cuenti-auth (`429` con `Retry-After`). El motor no agrega otro. |
| Respuesta de éxito | `201` con `name` |

Un `client_id` puede tener **un solo** registro de entrega.

### 5.2 Campos del body

El body es **estricto**: cualquier campo no listado responde `400`.

| Campo | Tipo | Obligatorio | Reglas exactas |
|---|---|---|---|
| `name` | string | Sí | Patrón `^[a-z0-9_-]{3,50}$`: de 3 a 50 caracteres, solo minúsculas sin tilde, dígitos, `_` y `-`. Inmutable: no se puede cambiar después. |
| `delivery` | objeto | Sí | Estricto: solo `url` y `token`. |
| `delivery.url` | string | Sí | URL `http:` o `https:`, máximo 2048 caracteres. Además tiene que pasar las reglas de [3.4](#34-qué-url-de-entrega-se-acepta). |
| `is_cache` | booleano | No | Solo `true` tiene efecto: tu sistema recibe el flujo de `cola_eventos_erp2` (todos los eventos de esa tabla, sin suscripciones ni validación de empresa) y deja de recibir los del flujo normal. Ausente o `false`: sistema normal. Se define solo al registrar y no se puede cambiar después. Cualquier otro tipo (por ejemplo la cadena `"true"`) da `400`. Pedilo solo si el administrador te lo indicó. |
| `delivery.token` | string | Sí | De 1 a 4096 caracteres. Registralo **sin** la palabra `Bearer`: el motor la antepone (ver [8.3](#83-autenticar-al-motor-en-tu-receptor)). Viaja como valor de un header HTTP: usá solo caracteres ASCII imprimibles, sin saltos de línea (un salto de línea hace fallar el ping con `Request to … failed (TypeError)`). |

Ejemplos de `name`: `mi-sistema` y `erp_sync2` son válidos; `Mi-Sistema` (mayúsculas), `ab` (corto), `mi sistema` (espacio) y `mi.sistema` (punto) no.

### 5.3 Petición de ejemplo

```bash
curl --request POST 'https://engine.example.com/systems/register' \
  --header 'X-Autorizacion-Sistema-Interno: <token de sistema>' \
  --header 'DPoP: <prueba DPoP de esta petición>' \
  --header 'Content-Type: application/json' \
  --data '{
    "name": "mi-sistema",
    "delivery": {
      "url": "https://tu-sistema.example/hooks/eventos",
      "token": "tu-token-de-entrega"
    }
  }'
```

```json
{
  "name": "mi-sistema",
  "delivery": {
    "url": "https://tu-sistema.example/hooks/eventos",
    "token": "tu-token-de-entrega"
  }
}
```

### 5.4 Respuesta de éxito

Código `201`:

```json
{
  "name": "mi-sistema"
}
```

No se devuelve ningún token: seguís usando el token de sistema de cuenti-auth.

### 5.5 Qué hace el motor, en orden

```mermaid
sequenceDiagram
    participant Dev as Tu código
    participant Motor
    participant CA as cuenti-auth
    participant Rec as Tu receptor
    Dev->>Motor: POST /systems/register
    Motor->>Motor: 1. Lectura del JSON
    Motor->>CA: 2. Valida token y DPoP
    CA-->>Motor: client_id y empresa
    Motor->>Motor: 3. Comprueba que el client_id esté habilitado
    Motor->>Motor: 4. Valida el body
    Motor->>Motor: 5. Comprueba que el client_id y el nombre estén libres
    Motor->>Motor: 6. Comprueba la URL y resuelve el DNS
    Motor->>Rec: 7. Ping POST con body vacío y X-Delivery-Type ping
    Rec-->>Motor: 2xx
    Motor->>Motor: 8. Crea el sistema vinculado a tu client_id
    Motor-->>Dev: 201 con name
```

| Paso | Qué pasa | Si falla |
|---|---|---|
| 1 | Lectura del JSON | `400` `Body inválido` / `413` `Body demasiado grande` |
| 2 | Validación del token y la prueba | `401` / `403` `Acceso denegado` / `429` / `503` ([4.3](#43-qué-responde-el-motor-ante-un-problema-de-autenticación)) |
| 3 | Habilitación del `client_id` | `403` `Sistema no habilitado en el motor` |
| 4 | Validación del body | `400` `Body inválido` |
| 5 | Conflictos | `409` `Este sistema ya tiene registro de entrega` / `409` `El nombre ya está en uso` |
| 6 | Guarda de la URL (formato, lista de hosts, IP resueltas) | `422` URL no permitida / `503` DNS |
| 7 | Ping a tu receptor con tu token de entrega | `422` con el motivo del ping |
| 8 | Creación del sistema | `409` si otro registro simultáneo ganó el mismo nombre o `client_id` |

Consecuencias importantes del orden:

- **Los conflictos se comprueban antes del ping.** Con un nombre ocupado o un `client_id` ya registrado ves `409` y tu receptor no recibe ningún ping.
- **Nada se guarda si el ping falla.** Podés corregir y repetir con el mismo nombre.

### 5.6 El ping de verificación

```http
POST /hooks/eventos HTTP/1.1
Host: tu-sistema.example
Content-Type: application/json
Authorization: Bearer tu-token-de-entrega
X-Delivery-Type: ping
X-Contract-Version: 1

{}
```

| Aspecto | Comportamiento |
|---|---|
| Método | `POST` |
| Headers del contrato | `Content-Type: application/json`, `Authorization: Bearer <token de entrega>`, `X-Delivery-Type: ping`, `X-Contract-Version: 1`. No lleva `Idempotency-Key`, `X-Event-Id` ni `X-Delivery-Attempt`. |
| Body | `{}` |
| Éxito | Cualquier `2xx`. El body de tu respuesta se ignora. |
| Fallo | Cualquier otro código, incluidos `401`, `403` y `3xx` |
| Redirecciones | No se siguen: un `3xx` es fallo |
| Timeout | 20 s por defecto, hasta recibir los headers de tu respuesta |
| Reintentos | Ninguno: un solo intento por llamada |
| Origen | Sale desde el host del motor |
| Cuándo se envía | Al registrarte y en cada `PATCH /systems/me/delivery`. No hay pings periódicos. |

Formato del `motivo` del `422` cuando el ping falla:

| Causa | `motivo` |
|---|---|
| Tu receptor respondió un código distinto de `2xx` | `https://tu-sistema.example responded 500` (origen de la URL y código) |
| Timeout | `Request to https://tu-sistema.example failed (AbortError)` |
| Conexión rechazada, TLS inválido u otro error de red | `Request to https://tu-sistema.example failed (TypeError)` |

El motivo nunca incluye la ruta, la query ni el token: solo el origen (`esquema://host:puerto`).

### 5.7 Respuestas de error

Los errores de autenticación (`401`, `403`, `429`, `503 Autenticación no disponible`) están en [4.3](#43-qué-responde-el-motor-ante-un-problema-de-autenticación). Los propios de `register`:

| Código | Body exacto | Causa | Qué hacer |
|---|---|---|---|
| `400` | `{"message":"Body inválido"}` | JSON mal formado; falta un campo; sobra un campo; `name` fuera del patrón; URL no `http`/`https` o de más de 2048; token de entrega vacío o de más de 4096; falta `Content-Type: application/json` | Corregí el body |
| `409` | `{"message":"El nombre ya está en uso"}` | Otro sistema tiene ese nombre (esto revela que existe, a propósito) | Elegí otro nombre |
| `409` | `{"message":"Este sistema ya tiene registro de entrega"}` | Tu `client_id` ya tiene un sistema | Usá `GET /systems/me` y `PATCH /systems/me/delivery` |
| `413` | `{"message":"Body demasiado grande"}` | Body de más de 100 KB | Reducí el body |
| `422` | `{"message":"No se pudo verificar el sistema de entrega","motivo":"La URL de entrega no está permitida"}` | La URL apunta a una dirección prohibida, lleva usuario o contraseña, o su host no está en la lista de hosts permitidos | Usá una URL pública o privada permitida ([3.4](#34-qué-url-de-entrega-se-acepta)) |
| `422` | `{"message":"No se pudo verificar el sistema de entrega","motivo":"https://tu-sistema.example responded 500"}` | El ping no obtuvo `2xx` (el motivo varía, ver [5.6](#56-el-ping-de-verificación)) | Hacé que tu receptor responda `2xx` al ping y reintentá |
| `503` | `{"message":"No se pudo resolver el host de entrega, reintente más tarde"}` | El DNS de tu host no resolvió | Revisá tu DNS y reintentá |
| `503` | `{"message":"No se pudo procesar la solicitud"}` | Fallo interno del motor (base de datos, cifrado) | Reintentá más tarde; si persiste, ver [sección 14](#14-dónde-pedir-ayuda) |
| `500` | `{"message":"Error interno"}` | Error inesperado del motor | Reintentá más tarde; si persiste, ver [sección 14](#14-dónde-pedir-ayuda) |

### 5.8 Casos límite

- **Dos registros simultáneos con el mismo nombre (o el mismo `client_id`).** Gana uno; el otro recibe `409`.
- **Reintento tras un `503`.** Si el primer intento llegó a crear el sistema, el segundo da `409 Este sistema ya tiene registro de entrega`. Comprobá con `GET /systems/me`.
- **URL con IPv6.** Escribila entre corchetes: `https://[2001:db8::10]/hooks/eventos`. Se aplica la misma lista de rangos prohibidos.
- **URL privada.** `http://10.20.30.40:8080/hooks` se acepta si el motor la alcanza. Es útil para receptores internos.
- **Loopback.** `http://127.0.0.1/...`, `http://localhost/...`, `http://[::1]/...` y `http://[::ffff:127.0.0.1]/...` se rechazan con `422`.
- **Nombre con mayúsculas.** `Mi-Sistema` responde `400`: el nombre no se normaliza.

---

## 6. Gestión de la cuenta

### 6.1 Ver tu sistema: `GET /systems/me`

```bash
curl 'https://engine.example.com/systems/me' \
  --header 'X-Autorizacion-Sistema-Interno: <token de sistema>' \
  --header 'DPoP: <prueba DPoP de esta petición>'
```

Respuesta `200`:

```json
{
  "name": "mi-sistema",
  "status": "active",
  "client_id": "<tu client_id>",
  "delivery": {
    "origin": "https://tu-sistema.example"
  }
}
```

| Campo | Significado |
|---|---|
| `name` | Nombre de tu sistema |
| `status` | `active`. Un sistema revocado no llega acá: responde `403`. |
| `client_id` | Tu identificador en cuenti-auth |
| `delivery.origin` | Solo el origen de tu URL de entrega (esquema, host y puerto). Si la URL guardada no se puede interpretar, vale `invalid-url`. |

**Lo que nunca devuelve:** la ruta completa de tu URL de entrega ni tu token de entrega.

Errores: los de autenticación ([4.3](#43-qué-responde-el-motor-ante-un-problema-de-autenticación)), incluido `403` `Sistema sin registro de entrega` si todavía no te registraste.

### 6.2 Cambiar la URL o el token de entrega: `PATCH /systems/me/delivery`

| Body | Efecto |
|---|---|
| `{"url":"https://nuevo.example/hooks"}` | Cambia solo la URL; se conserva el token de entrega actual |
| `{"token":"nuevo-token"}` | Cambia solo el token; se conserva la URL actual |
| `{"url":"…","token":"…"}` | Cambia ambos |

```bash
curl --request PATCH 'https://engine.example.com/systems/me/delivery' \
  --header 'X-Autorizacion-Sistema-Interno: <token de sistema>' \
  --header 'DPoP: <prueba DPoP de esta petición>' \
  --header 'Content-Type: application/json' \
  --data '{ "token": "nuevo-token-de-entrega" }'
```

El motor comprueba la URL resultante, hace un **ping con la combinación resultante** (URL nueva o actual, token nuevo o actual) y **solo guarda si el ping responde `2xx`**. Si algo falla, no cambia nada.

| Código | Body | Causa |
|---|---|---|
| `204` | (sin body) | Cambio guardado |
| `400` | `{"message":"Body inválido"}` | Body vacío `{}`, campo no permitido (por ejemplo `system`), URL inválida (solo `http:` o `https:`), token vacío o de más de 4096 caracteres |
| `401`, `403`, `429`, `503` | Ver [4.3](#43-qué-responde-el-motor-ante-un-problema-de-autenticación) | Autenticación |
| `422` | `{"message":"No se pudo verificar el sistema de entrega","motivo":"…"}` | URL no permitida o ping sin `2xx`, igual que en el registro |
| `503` | `{"message":"No se pudo resolver el host de entrega, reintente más tarde"}` | DNS |
| `503` | `{"message":"No se pudo procesar la solicitud"}` | Fallo interno |

**Efecto sobre las entregas en curso.** El motor lee la URL y el token en el momento de cada envío. Apenas el cambio se guarda, el próximo intento de cualquier entrega, incluidos los reintentos pendientes, usa los valores nuevos.

**Rotar el token de entrega sin corte:**

1. Hacé que tu receptor acepte el token viejo **y** el nuevo.
2. Llamá a `PATCH /systems/me/delivery` con `{"token":"nuevo"}`. El ping llega con el token nuevo.
3. Cuando ya no lleguen peticiones con el token viejo, retiralo de tu receptor.

**Cambiar la URL sin corte:**

1. Levantá el receptor nuevo y verificá que responde `2xx` al ping.
2. Mantené el viejo funcionando.
3. Llamá a `PATCH /systems/me/delivery` con `{"url":"nueva"}`.
4. Apagá el viejo cuando deje de recibir tráfico (una entrega que ya estaba en vuelo hacia la URL vieja puede terminar ahí).

### 6.3 Situaciones de cuenta

| Situación | Qué hacer |
|---|---|
| Necesitás un token de sistema nuevo, o se filtró | El motor no emite ni guarda tokens de acceso. Pedí uno nuevo a cuenti-auth y, si la credencial se filtró, pedile a la plataforma que la revoque. Revisá tus suscripciones con `GET /eventos` y tu origen con `GET /systems/me`. |
| Se filtró tu token de entrega | Rotalo con `PATCH /systems/me/delivery` siguiendo los pasos de 6.2 y dejá de aceptar el viejo en tu receptor |
| Tus llamadas dan `403` `Sistema no habilitado en el motor` | El administrador no habilitó tu `client_id` o lo deshabilitó. Hablá con él. |
| Tu sistema fue revocado | Todas tus llamadas responden `403` `Sistema revocado` y no recibís entregas. Hablá con el equipo del motor: la revocación y la reactivación no se hacen por API. |
| Querés cambiar el nombre | No se puede. Registrá un sistema nuevo (con otro `client_id`) y activá sus suscripciones. |
| Querés borrar tu sistema | No hay endpoint de baja. Desactivá tus suscripciones y pedile al equipo del motor que lo revoque. |

---

## 7. Suscripciones a eventos

### 7.1 Modelo

- Una suscripción es `id_empresa + evento + tu sistema`, con `es_activo`.
- Solo existen para vos las suscripciones de tu sistema. Activar o desactivar la tuya no afecta las de otros sistemas.
- **La empresa sale de tu token.** El `id_empresa` que mandás tiene que ser igual a la empresa de tu token de sistema. Si no, el motor responde `403` `La empresa no corresponde al token` y no aplica nada, tampoco en un pedido con varios eventos. No hay excepciones: un sistema que atiende varias empresas usa un token de cada una. `GET /eventos?id_empresa=X` con una `X` distinta de la de tu token también da `403`; sin `id_empresa` lista tus suscripciones de todas las empresas.
- Desactivar nunca borra: la suscripción queda con `es_activo: false` y se puede reactivar.
- Un mismo evento se entrega una vez a **cada** sistema con suscripción activa para esa empresa y ese evento, de forma independiente.

### 7.2 Endpoints

| Método y ruta | Para qué | `es_activo` |
|---|---|---|
| `POST /eventos` | Activar (o fijar el estado de) uno o varios eventos | Opcional, por defecto `true` |
| `PATCH /eventos/estado` | Desactivar o reactivar uno o varios eventos | Obligatorio |
| `GET /eventos` | Listar tus suscripciones | No aplica |

`POST /eventos` y `PATCH /eventos/estado` hacen la misma operación; la única diferencia es que en `PATCH` el campo `es_activo` es obligatorio. En los dos:

| Estado previo | `es_activo: true` | `es_activo: false` |
|---|---|---|
| No existe | La crea activa (`200`) | `404` `La suscripción no existe` |
| Existe activa | Sigue activa (`200`, actualiza `updated_at`) | La desactiva (`200`) |
| Existe inactiva | La reactiva (`200`) | Sigue inactiva (`200`) |

### 7.3 Reglas de validación del body

El body es **estricto**: cualquier campo no listado responde `400`, en particular `system` y `delivery`.

| Campo | Tipo | Obligatorio | Reglas |
|---|---|---|---|
| `id_empresa` | número o string | Sí | Número entero positivo seguro (`123`), o string de dígitos sin cero inicial (`"123"`). Se aceptan espacios alrededor del string (`" 123 "`). No valen `0`, negativos, decimales, `"0123"` ni `"12a"`. En las respuestas siempre vuelve como string. Tiene que ser la empresa de tu token (`403` si no). |
| `evento` | string | Uno de `evento` o `eventos` | Se recortan los espacios de los extremos; no puede quedar vacío. Distingue mayúsculas. Sin largo máximo propio. |
| `eventos` | array de strings | Uno de `evento` o `eventos` | Al menos 1 elemento; cada uno con las reglas de `evento`. Sin máximo de elementos (solo el límite de 100 KB del body). |
| `es_activo` | boolean | En `PATCH` sí; en `POST` no | `true` o `false` literales (`"true"` como string da `400`) |

Podés mandar `evento` y `eventos` a la vez: se combinan. Los duplicados se eliminan, manteniendo el primer orden de aparición (`evento` primero, después `eventos`).

El nombre del evento tiene que coincidir **exactamente** con el tipo que emite el origen (`event.type` en las entregas). Si activás `Payment_Create` y el origen emite `payment_create`, no vas a recibir nada. Consultá con el equipo del motor la lista de tipos disponibles.

### 7.4 Respuesta según la cantidad de eventos

La cantidad se cuenta **después** de eliminar duplicados.

| Caso | Código global | Body |
|---|---|---|
| 1 evento, éxito | `200` | El registro de la suscripción |
| 1 evento, no existe y pediste desactivar | `404` | `{id_empresa, evento, system, message: "La suscripción no existe"}` |
| 1 evento, fallo del motor | `503` | `{id_empresa, evento, system, message: "No se pudo confirmar la configuración; puede reintentar la solicitud"}` |
| Varios eventos, todos con éxito | `200` | `{"resultados":[…]}` |
| Varios eventos, al menos uno falló | `207` | `{"resultados":[…]}` |

Cada elemento de `resultados` tiene `status` (`200`, `404` o `503`) y `body` (el mismo body que tendría la respuesta de ese evento solo), en el mismo orden que los eventos del pedido. Cada evento es una escritura independiente: **no es todo o nada**. Un `207` puede tener todos sus elementos fallidos.

Ojo: `{"eventos":["a"]}` y `{"eventos":["a","a"]}` son un solo evento y responden con el formato de evento único, sin `resultados`.

### 7.5 Activar un evento

```bash
curl --request POST 'https://engine.example.com/eventos' \
  --header 'X-Autorizacion-Sistema-Interno: <token de sistema>' \
  --header 'DPoP: <prueba DPoP de esta petición>' \
  --header 'Content-Type: application/json' \
  --data '{ "id_empresa": "123", "evento": "payment_create" }'
```

Respuesta `200`:

```json
{
  "id_empresa": "123",
  "evento": "payment_create",
  "system": "mi-sistema",
  "es_activo": true,
  "created_at": "2026-10-26T15:00:00.000Z",
  "updated_at": "2026-10-26T15:00:00.000Z"
}
```

`created_at` se fija al crear la suscripción y no cambia; `updated_at` cambia en cada escritura, aunque el estado sea el mismo. Ignorá cualquier campo adicional que pudiera aparecer.

### 7.6 Activar varios eventos

```bash
curl --request POST 'https://engine.example.com/eventos' \
  --header 'X-Autorizacion-Sistema-Interno: <token de sistema>' \
  --header 'DPoP: <prueba DPoP de esta petición>' \
  --header 'Content-Type: application/json' \
  --data '{ "id_empresa": 123, "eventos": ["payment_create", "invoice_create"] }'
```

Respuesta `200`:

```json
{
  "resultados": [
    {
      "status": 200,
      "body": {
        "id_empresa": "123",
        "evento": "payment_create",
        "system": "mi-sistema",
        "es_activo": true,
        "created_at": "2026-10-26T15:00:00.000Z",
        "updated_at": "2026-10-26T15:00:00.000Z"
      }
    },
    {
      "status": 200,
      "body": {
        "id_empresa": "123",
        "evento": "invoice_create",
        "system": "mi-sistema",
        "es_activo": true,
        "created_at": "2026-10-26T15:00:00.000Z",
        "updated_at": "2026-10-26T15:00:00.000Z"
      }
    }
  ]
}
```

### 7.7 Desactivar y reactivar

```bash
curl --request PATCH 'https://engine.example.com/eventos/estado' \
  --header 'X-Autorizacion-Sistema-Interno: <token de sistema>' \
  --header 'DPoP: <prueba DPoP de esta petición>' \
  --header 'Content-Type: application/json' \
  --data '{ "id_empresa": "123", "evento": "payment_create", "es_activo": false }'
```

Respuesta `200`:

```json
{
  "id_empresa": "123",
  "evento": "payment_create",
  "system": "mi-sistema",
  "es_activo": false,
  "created_at": "2026-10-26T15:00:00.000Z",
  "updated_at": "2026-10-26T16:30:00.000Z"
}
```

Para reactivar, el mismo pedido con `"es_activo": true`.

Desactivar uno que no existe, respuesta `404`:

```json
{
  "id_empresa": "123",
  "evento": "evento_inexistente",
  "system": "mi-sistema",
  "message": "La suscripción no existe"
}
```

Desactivar varios con uno inexistente, respuesta `207`:

```json
{
  "resultados": [
    {
      "status": 200,
      "body": {
        "id_empresa": "123",
        "evento": "payment_create",
        "system": "mi-sistema",
        "es_activo": false,
        "created_at": "2026-10-26T15:00:00.000Z",
        "updated_at": "2026-10-26T16:30:00.000Z"
      }
    },
    {
      "status": 404,
      "body": {
        "id_empresa": "123",
        "evento": "evento_inexistente",
        "system": "mi-sistema",
        "message": "La suscripción no existe"
      }
    }
  ]
}
```

**Efecto de desactivar sobre entregas pendientes.** El motor comprueba la suscripción antes de cada intento. Si desactivás mientras una entrega espera un reintento, ese reintento no se envía y la entrega se descarta. Reactivar después no reenvía los eventos descartados ni los que ocurrieron mientras estaba inactiva.

### 7.8 Listar: `GET /eventos`

```bash
curl 'https://engine.example.com/eventos' \
  --header 'X-Autorizacion-Sistema-Interno: <token de sistema>' \
  --header 'DPoP: <prueba DPoP de esta petición>'

curl 'https://engine.example.com/eventos?id_empresa=123' \
  --header 'X-Autorizacion-Sistema-Interno: <token de sistema>' \
  --header 'DPoP: <prueba DPoP de esta petición>'
```

| Parámetro | Obligatorio | Reglas |
|---|---|---|
| `id_empresa` | No | Si va, tiene que cumplir `^[1-9][0-9]*$` exactamente (sin espacios). Repetido (`?id_empresa=1&id_empresa=2`) da `400`. |

Respuesta `200`, con tus suscripciones activas e inactivas, ordenadas por empresa (numéricamente) y después por evento:

```json
{
  "suscripciones": [
    {
      "id_empresa": "123",
      "evento": "invoice_create",
      "system": "mi-sistema",
      "es_activo": true,
      "created_at": "2026-10-26T15:00:00.000Z",
      "updated_at": "2026-10-26T15:00:00.000Z"
    },
    {
      "id_empresa": "123",
      "evento": "payment_create",
      "system": "mi-sistema",
      "es_activo": false,
      "created_at": "2026-10-26T15:00:00.000Z",
      "updated_at": "2026-10-26T16:30:00.000Z"
    }
  ]
}
```

Cada elemento trae exactamente esos seis campos. Sin suscripciones, la respuesta es `{"suscripciones":[]}`. No hay paginación.

| Código | Body | Causa |
|---|---|---|
| `400` | `{"message":"id_empresa debe ser un número positivo"}` | `id_empresa` inválido |
| `403` | `{"message":"La empresa no corresponde al token"}` | `id_empresa` distinto de la empresa de tu token |
| `503` | `{"message":"No se pudieron consultar las suscripciones"}` | Fallo interno; reintentá |

### 7.9 Errores de validación (`400`)

Un JSON mal formado responde `{"message":"Body inválido"}`. Un JSON válido que no cumple las reglas responde:

```json
{
  "message": "Configuración de suscripción inválida",
  "errors": [
    {
      "code": "unrecognized_keys",
      "keys": ["system"],
      "path": [],
      "message": "Unrecognized key: \"system\""
    }
  ]
}
```

`errors` es la lista de problemas de validación, en inglés y con formato de la librería de validación. Ejemplos reales de elementos:

| Pedido | Elemento de `errors` |
|---|---|
| Sin `evento` ni `eventos` | `{"code":"custom","path":[],"message":"evento or eventos is required"}` |
| `PATCH` sin `es_activo` | `{"code":"custom","path":[],"message":"es_activo is required"}` |
| Con `system` o `delivery` | `{"code":"unrecognized_keys","keys":["system"],"path":[],"message":"Unrecognized key: \"system\""}` |
| `"es_activo":"true"` | `{"expected":"boolean","code":"invalid_type","path":["es_activo"],"message":"Invalid input: expected boolean, received string"}` |
| `"evento":"   "` | `{"origin":"string","code":"too_small","minimum":1,"inclusive":true,"path":["evento"],"message":"Too small: expected string to have >=1 characters"}` |
| `"eventos":[]` | `{"origin":"array","code":"too_small","minimum":1,"inclusive":true,"path":["eventos"],"message":"Too small: expected array to have >=1 items"}` |
| `"id_empresa":"0123"` | `{"origin":"string","code":"invalid_format","format":"regex","pattern":"/^[1-9]\\d*$/","path":["id_empresa"],"message":"Invalid string: must match pattern /^[1-9]\\d*$/"}` |
| `"id_empresa":0` o sin `id_empresa` | Un elemento con `"code":"invalid_union"` y `"path":["id_empresa"]` |
| Sin body o sin `Content-Type: application/json` | `{"expected":"object","code":"invalid_type","path":[],"message":"Invalid input: expected object, received undefined"}` |

Usá `path` y `code` para diagnosticar; no dependas del texto de `message` dentro de `errors`, que viene de la librería.

Si el body es válido pero `id_empresa` no es la empresa de tu token, la respuesta es `403` `{"message":"La empresa no corresponde al token"}`.

### 7.10 La primera activación de un evento para una empresa

Cuando una suscripción todavía no existe y **ningún** sistema tuvo nunca una suscripción para esa `id_empresa` y ese `evento` (activa o no), el motor le pide al origen que empiece a emitir ese evento para esa empresa, y espera su confirmación (hasta 20 s por defecto).

- Si el origen confirma, la suscripción se guarda y respondés `200`.
- Si no confirma, no responde a tiempo o el servicio de activación no está configurado, la suscripción **no** se guarda y ese evento responde `503` `No se pudo confirmar la configuración; puede reintentar la solicitud`.

Repetir exactamente el mismo pedido es seguro. Las activaciones siguientes de la misma empresa y evento (tuyas o de otro sistema) no consultan al origen. Desactivar nunca le pide al origen que deje de emitir.

### 7.11 Idempotencia y aislamiento

- Repetir un `POST` o `PATCH` con el mismo body deja el mismo estado. Solo cambia `updated_at`.
- Dos sistemas pueden tener la misma `id_empresa + evento`; cada uno ve y modifica solo la suya. Si otro sistema intenta desactivar "tu" suscripción, recibe `404`, porque para él no existe.

---

## 8. Recibir entregas

### 8.1 La petición de evento

```http
POST /hooks/eventos HTTP/1.1
Host: tu-sistema.example
Content-Type: application/json
Authorization: Bearer tu-token-de-entrega
Idempotency-Key: PROD:erp:3249:918273:mi-sistema
X-Event-Id: 918273
X-Delivery-Attempt: 1
X-Delivery-Type: event
X-Contract-Version: 1

{"id_company":3249,"id_branch":0,"event":{"type":"customer_update","data":{"ref":4978}}}
```

| Header | Valor | Uso |
|---|---|---|
| `Content-Type` | `application/json` | Siempre JSON |
| `Authorization` | `Bearer <tu token de entrega>` | Verificá que la petición viene del motor |
| `Idempotency-Key` | `<entorno>:erp:<id_empresa>:<id del evento>:<nombre del sistema>` | Clave única de esta entrega (evento por sistema). Es estable entre reintentos y reprocesos. Usala para deduplicar. Tratala como texto opaco. |
| `X-Event-Id` | Id numérico del evento en el origen | El mismo evento lleva el mismo id en todos los sistemas |
| `X-Delivery-Attempt` | `1`, `2`, … | Número de intento. Empieza en 1 y crece en cada intento; puede saltar números (por ejemplo, si un intento falló antes de llegar a tu receptor). |
| `X-Delivery-Type` | `event` | En el ping vale `ping` |
| `X-Contract-Version` | `1` | Versión del contrato |

La petición puede llevar otros headers estándar de HTTP (`Host`, `Content-Length` y los que agregue el cliente HTTP del motor). No forman parte del contrato: no dependas de ellos.

### 8.2 El body

El body es el objeto del evento **tal como lo emite el origen**. El motor no renombra campos y, si el evento trae campos adicionales, llegan intactos. Solo hace dos ajustes: agrega `id_company` (tomado de la empresa del evento) si el evento no lo trae, y quita los espacios de los extremos de `event.type`.

```json
{
  "id_company": 3249,
  "id_branch": 0,
  "event": {
    "type": "customer_update",
    "data": {
      "ref": 4978
    }
  }
}
```

| Campo | Tipo | Garantía |
|---|---|---|
| `id_company` | entero positivo | Siempre presente. Es la `id_empresa` de tu suscripción, como número. |
| `event` | objeto | Siempre presente |
| `event.type` | string no vacío | Siempre presente. Es el nombre del evento al que te suscribiste. Es el único lugar donde viaja el tipo. |
| `event.data` | objeto | Siempre presente. Contenido propio de cada tipo de evento. |
| `id_branch` | según el origen | Se envía tal cual viene (`0` o `null` significan "sin sucursal"). Si el evento no lo trae, no se agrega. |
| Otros campos | cualquiera | Pueden aparecer; ignorá los que no conozcas |

El esquema de `event.data` depende de cada tipo de evento y lo define el origen, no el motor (no verificado: no hay catálogo de esquemas en el motor).

### 8.3 Autenticar al motor en tu receptor

El motor arma el header así: `Authorization: Bearer ` + el token de entrega que registraste. Por eso:

- Registrá el token **sin** la palabra `Bearer`. Si registrás `Bearer abc`, vas a recibir `Authorization: Bearer Bearer abc`.
- En tu receptor, compará el valor después de `Bearer ` con tu token, preferentemente con una comparación de tiempo constante.
- Usá un token de caracteres imprimibles ASCII sin espacios: los caracteres no válidos en un header HTTP hacen fallar el envío.
- El ping lleva el mismo header: validalo también ahí.

### 8.4 Cómo responder

Respondé `2xx` cuando el evento quedó aceptado. El body de tu respuesta se ignora siempre (podés responder vacío).

| Tu respuesta | Clasificación | Qué hace el motor |
|---|---|---|
| `200` a `299` | Éxito | La entrega queda completada y no se reenvía |
| `401`, `403` | Reintentable | Reintenta (cubre el desfase durante una rotación del token de entrega) |
| `408`, `429` | Reintentable | Reintenta |
| `500` a `599` | Reintentable | Reintenta |
| Timeout (20 s por defecto) | Reintentable | Reintenta |
| Error de red, conexión rechazada, TLS, DNS | Reintentable | Reintenta |
| `3xx` (cualquier redirección) | Permanente | No sigue la redirección; va a la cola de fallidos sin reintentar |
| Cualquier otro `4xx` (`400`, `404`, `409`, `410`, `422`, …) | Permanente | Va a la cola de fallidos sin reintentar |
| URL que pasó a apuntar a una dirección prohibida | Permanente | Va a la cola de fallidos |

Detalles:

- El header `Retry-After` se ignora: los reintentos siguen el calendario del motor.
- El timeout cuenta hasta que llegan los headers de tu respuesta. Si tu proceso es largo, respondé `2xx` enseguida y procesá en segundo plano.
- Elegí los códigos con intención: un `400` o `404` por un error transitorio tuyo hace que pierdas el evento (queda en la cola de fallidos). Si querés que el motor reintente, respondé `503`.

### 8.5 Reintentos y cola de fallidos

```mermaid
flowchart TD
    A["Intento de entrega"] --> B{"Suscripción activa?"}
    B -- No --> C["Descartada, no se envía"]
    B -- Sí --> D{"Ya entregada antes con 2xx?"}
    D -- Sí --> E["No se reenvía"]
    D -- No --> R{"Sistema revocado?"}
    R -- Sí --> C
    R -- No --> F["POST a tu receptor"]
    F --> G{"Resultado"}
    G -- 2xx --> H["Completada"]
    G -- Permanente --> I["Cola de fallidos"]
    G -- Reintentable --> J{"Quedan reintentos?"}
    J -- Sí --> K["Espera 30 s por defecto"]
    K --> A
    J -- No --> I
    I --> L["Un operador decide si reprocesar"]
```

| Parámetro | Valor por defecto |
|---|---|
| Reintentos después del primer intento | 5 (hasta 6 intentos en total) |
| Espera entre intentos | 30 s, fija (sin crecimiento exponencial); puede ser algo mayor si hay cola |
| Timeout por intento | 20 s |
| Ventana aproximada total | Unos 2,5 minutos de esperas, más la duración de cada intento |
| Después de agotar los reintentos | La entrega queda en la cola de fallidos de tu sistema |
| Fallo permanente | Va a la cola de fallidos en el primer intento, sin consumir reintentos |

La cola de fallidos no se reprocesa sola y no tenés acceso a ella. Si necesitás que te reenvíen eventos, pedíselo al equipo del motor con los datos de la [sección 14](#14-dónde-pedir-ayuda) (los `X-Event-Id` o `Idempotency-Key` y el rango de horas).

**Cambios durante los reintentos:**

| Cambio | Efecto en el próximo intento |
|---|---|
| Cambiás la URL o el token de entrega | Usa los valores nuevos |
| Desactivás la suscripción | No se envía; la entrega se descarta |
| Tu sistema es revocado | No se envía; la entrega se descarta |
| Tu DNS pasa a resolver a una dirección prohibida | Fallo permanente, cola de fallidos |
| Tu DNS deja de resolver | Fallo reintentable |

**Cuándo empezás a recibir.** Después de registrarte, el motor empieza a consumir las entregas de tu sistema en hasta 30 segundos (por defecto). Los eventos de ese lapso no se pierden: esperan en tu cola.

### 8.6 Idempotencia y duplicados

La entrega es **al menos una vez**. El motor evita reenviar una entrega que ya recibió `2xx`, pero un mismo evento puede llegarte más de una vez si, por ejemplo:

- procesaste el evento pero tu respuesta llegó después del timeout;
- el motor no alcanzó a registrar tu `2xx` (reinicio o fallo interno);
- un operador reprocesó entregas.

Cómo deduplicar:

1. Usá `Idempotency-Key` como clave única. Es distinta por sistema y estable entre reintentos.
2. Guardá la clave de lo que ya procesaste. Si llega de nuevo, respondé `2xx` sin repetir el efecto.
3. `X-Event-Id` sirve para correlacionar el mismo evento entre sistemas, pero no es único por sí solo entre entornos: preferí `Idempotency-Key`.

### 8.7 Orden

**No hay garantía de orden.** El motor procesa eventos en paralelo y un reintento sale después de eventos más nuevos. Si el orden importa, usalo a partir de los datos del evento (por ejemplo, fechas o versiones dentro de `event.data`) y no del orden de llegada.

### 8.8 Concurrencia

Con la configuración por defecto, cada proceso del motor envía las entregas de un mismo sistema de a una por vez. Un receptor lento reduce tu ritmo de entrega, no el de otros sistemas. La cantidad de procesos del motor depende del despliegue (no verificado).

### 8.9 El ping

Ver [5.6](#56-el-ping-de-verificación). Es un `POST` a la misma URL, con `Content-Type: application/json`, `Authorization: Bearer <tu token de entrega>`, `X-Delivery-Type: ping`, `X-Contract-Version: 1` y el body `{}`. **No** lleva `Idempotency-Key`, `X-Event-Id` ni `X-Delivery-Attempt`. Distinguilo por `X-Delivery-Type: ping`, no por el body. Validá el token, respondé `2xx` sin procesar nada y sin exigir `Idempotency-Key`. Si respondés otra cosa, el registro (o el `PATCH /systems/me/delivery`) falla con `422`.

### 8.10 Eventos que no te interesan

El motor no filtra eventos por reglas de negocio. Si recibís uno que no vas a procesar, respondé `2xx` e ignoralo. Un `4xx` no reintentable lo manda a la cola de fallidos y le genera trabajo a un operador. Si no querés un tipo de evento nunca más, desactivá la suscripción.

### 8.11 Receptor de referencia

Receptor mínimo en Node.js con Express (Node 18 o superior; `npm install express`). Guardalo como `receptor.mjs` y arrancalo con `DELIVERY_TOKEN=<tu token de entrega> node receptor.mjs`. Registrá la URL `https://tu-sistema.example/hooks/eventos` (la ruta es `/hooks/eventos`). Hace cuatro cosas: valida el token, atiende el ping, deduplica por `Idempotency-Key` y responde `2xx` enseguida.

```js
import { createHash, timingSafeEqual } from 'node:crypto'
import express from 'express'

const DELIVERY_TOKEN = process.env.DELIVERY_TOKEN // el token de entrega que registraste (sin "Bearer")
const PORT = Number(process.env.PORT ?? 3000)
if (!DELIVERY_TOKEN) throw new Error('Falta DELIVERY_TOKEN')

// Comparación en tiempo constante (se hashea para igualar los largos).
const digest = (value) => createHash('sha256').update(value).digest()
const tokenValido = (header) => {
  const match = /^Bearer (.+)$/.exec(header ?? '')
  return match !== null && timingSafeEqual(digest(match[1]), digest(DELIVERY_TOKEN))
}

// Demo en memoria. En producción usá una tabla con restricción UNIQUE sobre la clave.
const procesadas = new Set()

const app = express()

app.post('/hooks/eventos', express.json({ limit: '1mb' }), (req, res) => {
  // 401 es reintentable para el motor: cubre el desfase de una rotación del token.
  if (!tokenValido(req.get('Authorization'))) return res.sendStatus(401)

  // Ping de verificación (registro y PATCH /systems/me/delivery): no se procesa.
  if (req.get('X-Delivery-Type') === 'ping') return res.sendStatus(204)

  const clave = req.get('Idempotency-Key')
  if (!clave) return res.sendStatus(400)
  if (procesadas.has(clave)) return res.sendStatus(200) // duplicado: ya lo tenías

  const { id_company, id_branch, event } = req.body
  procesadas.add(clave)

  // Respondé enseguida y procesá en segundo plano.
  setImmediate(() => {
    console.log(
      `evento ${req.get('X-Event-Id')} (intento ${req.get('X-Delivery-Attempt')})`,
      event.type, 'empresa', id_company, 'sucursal', id_branch, event.data
    )
  })
  res.sendStatus(202)
})

// Body que no es JSON válido: 400 (permanente) en vez de un 500 que el motor reintentaría.
app.use((err, _req, res, _next) => res.sendStatus(err.status ?? 500))

app.listen(PORT, () => console.log(`Receptor escuchando en :${PORT}`))
```

Probalo localmente antes de registrarte (`DELIVERY_TOKEN=mi-token node receptor.mjs`):

```bash
# Ping: 204
curl -i -X POST http://localhost:3000/hooks/eventos \
  -H 'Authorization: Bearer mi-token' -H 'Content-Type: application/json' \
  -H 'X-Delivery-Type: ping' -d '{}'

# Evento: 202 la primera vez, 200 si repetís la misma Idempotency-Key
curl -i -X POST http://localhost:3000/hooks/eventos \
  -H 'Authorization: Bearer mi-token' -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: PROD:erp:3249:918273:mi-sistema' -H 'X-Event-Id: 918273' \
  -H 'X-Delivery-Attempt: 1' -H 'X-Delivery-Type: event' -H 'X-Contract-Version: 1' \
  -d '{"id_company":3249,"id_branch":0,"event":{"type":"customer_update","data":{"ref":4978}}}'

# Token incorrecto: 401
curl -i -X POST http://localhost:3000/hooks/eventos -H 'Authorization: Bearer otro'
```

Detalles del ejemplo:

- Para que el motor te alcance, tu receptor tiene que estar detrás de una URL que cumpla las reglas de [3.4](#34-qué-url-de-entrega-se-acepta).
- `app.use(... express.json())` solo parsea si llega `Content-Type: application/json`; el motor siempre lo envía.
- Si tu proceso tarda, no hagas el trabajo dentro del manejador: encolalo (base de datos, cola de mensajes) y respondé `2xx`. Guardá la clave **antes** de responder, o bien en la misma transacción que el efecto.

---

## 9. Tabla maestra de errores

### 9.1 Por endpoint

| Endpoint | Código | Body exacto | Causa | Acción |
|---|---|---|---|---|
| Cualquiera con body | `400` | `{"message":"Body inválido"}` | JSON mal formado | Corregí el JSON |
| Cualquiera con body | `413` | `{"message":"Body demasiado grande"}` | Body de más de 100 KB | Reducí el body o partí el pedido |
| Ruta o método inexistente | `404` | `{"message":"No encontrado"}` | Ruta o método que no existe | Revisá método y ruta |
| Cualquiera | `500` | `{"message":"Error interno"}` | Error inesperado | Reintentá y reportalo |
| `POST /systems/register` | `400` | `{"message":"Body inválido"}` | Body fuera de las reglas | Corregí el body |
| `POST /systems/register` | `409` | `{"message":"El nombre ya está en uso"}` | Nombre ocupado | Elegí otro |
| `POST /systems/register` | `409` | `{"message":"Este sistema ya tiene registro de entrega"}` | Tu `client_id` ya tiene un sistema | Usá `GET /systems/me` |
| `POST /systems/register` | `422` | `{"message":"No se pudo verificar el sistema de entrega","motivo":"La URL de entrega no está permitida"}` | URL prohibida | Cambiá la URL |
| `POST /systems/register` | `422` | `{"message":"No se pudo verificar el sistema de entrega","motivo":"<origen> responded <código>"}` o `"Request to <origen> failed (<error>)"` | Ping sin `2xx` | Arreglá el receptor |
| `POST /systems/register` | `503` | `{"message":"No se pudo resolver el host de entrega, reintente más tarde"}` | DNS | Revisá el DNS y reintentá |
| `POST /systems/register` | `503` | `{"message":"No se pudo procesar la solicitud"}` | Fallo interno | Reintentá; si después da `409`, comprobá con `GET /systems/me` |
| `/systems/*` y `/eventos` | `401` | `{"message":"Token inválido","motivo":"…"}` | Falta el token o el header `DPoP`, esquema distinto de `DPoP`, token que no es de sistema, o rechazo de cuenti-auth | Revisá el token y generá una prueba DPoP nueva ([4.3](#43-qué-responde-el-motor-ante-un-problema-de-autenticación)) |
| `/systems/*` y `/eventos` | `401` | `{"message":"Credencial ambigua","motivo":"ambigua"}` | Mandaste las dos formas de credencial | Usá una sola |
| `/systems/*` y `/eventos` | `403` | `{"message":"Sistema no habilitado en el motor"}` | Tu `client_id` no está habilitado | Hablá con el administrador |
| `/systems/*` y `/eventos` | `403` | `{"message":"Acceso denegado","motivo":"csrf"}` o `"origen_no_permitido"` | cuenti-auth rechazó el origen | Llamá desde un servidor, sin cabeceras de navegador |
| `/systems/me*` y `/eventos` | `403` | `{"message":"Sistema sin registro de entrega"}` | Todavía no llamaste a `register` | Registrá tu sistema |
| `/systems/me*` y `/eventos` | `403` | `{"message":"Sistema revocado"}` | Sistema revocado | Hablá con el equipo del motor |
| `/systems/*` y `/eventos` | `429` | `{"message":"Demasiadas solicitudes"}` con `Retry-After` | cuenti-auth te limitó | Esperá los segundos de `Retry-After` |
| `/systems/*` y `/eventos` | `503` | `{"message":"Autenticación no disponible"}` | cuenti-auth no respondió, o no se pudo determinar tu IP | Reintentá con una prueba DPoP nueva |
| `GET /systems/me` | `503` | `{"message":"No se pudo procesar la solicitud"}` | Fallo interno | Reintentá |
| `PATCH /systems/me/delivery` | `400` | `{"message":"Body inválido"}` | Body vacío, campo extra, URL o token inválidos | Corregí el body |
| `PATCH /systems/me/delivery` | `422` | `{"message":"No se pudo verificar el sistema de entrega","motivo":"…"}` | URL prohibida o ping sin `2xx` | Igual que en el registro |
| `PATCH /systems/me/delivery` | `503` | `{"message":"No se pudo resolver el host de entrega, reintente más tarde"}` | DNS | Reintentá |
| `PATCH /systems/me/delivery` | `503` | `{"message":"No se pudo procesar la solicitud"}` | Fallo interno | Reintentá |
| `POST /eventos`, `PATCH /eventos/estado` | `400` | `{"message":"Configuración de suscripción inválida","errors":[…]}` | Body fuera de las reglas | Revisá `errors` |
| `POST /eventos`, `PATCH /eventos/estado` | `403` | `{"message":"La empresa no corresponde al token"}` | `id_empresa` distinto de la empresa del token | Usá el token de esa empresa |
| `POST /eventos`, `PATCH /eventos/estado` | `404` | `{"id_empresa":"…","evento":"…","system":"…","message":"La suscripción no existe"}` | Desactivar algo que no existe | Activalo primero, o ignoralo |
| `POST /eventos`, `PATCH /eventos/estado` | `503` | `{"id_empresa":"…","evento":"…","system":"…","message":"No se pudo confirmar la configuración; puede reintentar la solicitud"}` | Fallo al guardar o el origen no confirmó la primera activación | Repetí el mismo pedido |
| `POST /eventos`, `PATCH /eventos/estado` | `207` | `{"resultados":[…]}` | Varios eventos con algún fallo | Reintentá solo los fallidos |
| `GET /eventos` | `400` | `{"message":"id_empresa debe ser un número positivo"}` | Query inválida | Corregí `id_empresa` |
| `GET /eventos` | `403` | `{"message":"La empresa no corresponde al token"}` | `?id_empresa=` distinto de la empresa del token | Usá el token de esa empresa |
| `GET /eventos` | `503` | `{"message":"No se pudieron consultar las suscripciones"}` | Fallo interno | Reintentá |

### 9.2 Por código HTTP

**`400` Bad Request**

| Body | Dónde | Causa |
|---|---|---|
| `{"message":"Body inválido"}` | Cualquier ruta | JSON mal formado, o un JSON cuyo primer nivel no es objeto ni arreglo |
| `{"message":"Body inválido"}` | `/systems/*` | El body no cumple el esquema estricto de la ruta (incluye body ausente o sin `Content-Type: application/json`) |
| `{"message":"Configuración de suscripción inválida","errors":[…]}` | `POST /eventos`, `PATCH /eventos/estado` | El body no cumple las reglas de [7.3](#73-reglas-de-validación-del-body), incluido traer `system` o `delivery` |
| `{"message":"id_empresa debe ser un número positivo"}` | `GET /eventos` | Query `id_empresa` inválida o repetida |

**`401` Unauthorized**

| Body | Dónde | Causa |
|---|---|---|
| `{"message":"Token inválido","motivo":"sin_credencial"}` | `/systems/*`, `/eventos` | Falta el token, o `Authorization` con esquema distinto de `DPoP`, o `X-Cuenti-Integracion` |
| `{"message":"Token inválido","motivo":"dpop"}` | `/systems/*`, `/eventos` | Falta el header `DPoP` |
| `{"message":"Token inválido","motivo":"tipo"}` | `/systems/*`, `/eventos` | El token no es de un sistema |
| `{"message":"Token inválido","motivo":"<motivo>"}` | `/systems/*`, `/eventos` | cuenti-auth rechazó el token o la prueba. Sin motivo válido: `invalida`. |
| `{"message":"Credencial ambigua","motivo":"ambigua"}` | `/systems/*`, `/eventos` | Mandaste las dos formas de credencial a la vez |

**`403` Forbidden**

| Body | Dónde | Causa |
|---|---|---|
| `{"message":"Sistema no habilitado en el motor"}` | `/systems/*`, `/eventos` | Tu `client_id` no está habilitado, o fue deshabilitado |
| `{"message":"Acceso denegado","motivo":"csrf"}` o `"origen_no_permitido"` | `/systems/*`, `/eventos` | cuenti-auth rechazó el origen de la petición |
| `{"message":"Sistema sin registro de entrega"}` | `/systems/me*`, `/eventos` | Tu `client_id` no tiene sistema registrado |
| `{"message":"Sistema revocado"}` | `/systems/me*`, `/eventos` | Tu sistema está revocado |
| `{"message":"La empresa no corresponde al token"}` | `/eventos` | `id_empresa` distinto de la empresa del token |

**`404` Not Found**

| Body | Dónde | Causa |
|---|---|---|
| `{"message":"No encontrado"}` | Cualquier ruta o método inexistente | Por ejemplo `GET /systems/register` o `DELETE /eventos` |
| `{…,"message":"La suscripción no existe"}` | `POST /eventos`, `PATCH /eventos/estado` | `es_activo: false` sobre una suscripción que no existe |

**`409` Conflict**

| Body | Dónde | Causa |
|---|---|---|
| `{"message":"El nombre ya está en uso"}` | `POST /systems/register` | Nombre ocupado |
| `{"message":"Este sistema ya tiene registro de entrega"}` | `POST /systems/register` | Tu `client_id` ya tiene un sistema |

**`413` Payload Too Large**

| Body | Dónde | Causa |
|---|---|---|
| `{"message":"Body demasiado grande"}` | Cualquier ruta con body | Más de 100 KB |

**`422` Unprocessable Content**

| Body | Dónde | Causa |
|---|---|---|
| `{"message":"No se pudo verificar el sistema de entrega","motivo":"La URL de entrega no está permitida"}` | `register`, `PATCH /systems/me/delivery` | URL prohibida |
| `{"message":"No se pudo verificar el sistema de entrega","motivo":"<detalle del ping>"}` | `register`, `PATCH /systems/me/delivery` | Ping sin `2xx` |

**`429` Too Many Requests**

| Body | Dónde | Causa |
|---|---|---|
| `{"message":"Demasiadas solicitudes"}` | `/systems/*`, `/eventos` | cuenti-auth te limitó. La respuesta trae `Retry-After` (segundos). |

**`500` Internal Server Error**

| Body | Dónde | Causa |
|---|---|---|
| `{"message":"Error interno"}` | Cualquiera | Error inesperado no clasificado |

**`503` Service Unavailable** (siempre reintentable)

| Body | Dónde | Causa |
|---|---|---|
| `{"message":"Autenticación no disponible"}` | `/systems/*`, `/eventos` | cuenti-auth no respondió, respondió algo inesperado, o el motor no pudo determinar tu IP |
| `{"message":"No se pudo procesar la solicitud"}` | `/systems/*` | Fallo interno |
| `{"message":"No se pudo resolver el host de entrega, reintente más tarde"}` | `register`, `PATCH /systems/me/delivery` | DNS |
| `{…,"message":"No se pudo confirmar la configuración; puede reintentar la solicitud"}` | `POST /eventos`, `PATCH /eventos/estado` | Fallo al guardar o primera activación no confirmada |
| `{"message":"No se pudieron consultar las suscripciones"}` | `GET /eventos` | Fallo interno |

---

## 10. Límites y cuotas

### 10.1 Límite de frecuencia

| Aspecto | Valor |
|---|---|
| Quién limita | cuenti-auth, no el motor. El motor no cuenta intentos en `/systems` ni en `/eventos`. |
| Respuesta | `429` `{"message":"Demasiadas solicitudes"}` con el header `Retry-After` en segundos |
| Qué hacer | Esperar lo que indica `Retry-After` y reintentar con una prueba DPoP nueva |
| Límite de `/admin` | Es del administrador (intentos fallidos de clave por IP); no te afecta |

### 10.2 Tamaños y longitudes

| Elemento | Mínimo | Máximo |
|---|---|---|
| Body de cualquier llamada | | 100 KB |
| `name` | 3 | 50, patrón `^[a-z0-9_-]{3,50}$` |
| `delivery.url` / `url` | | 2048 |
| `delivery.token` / `token` | 1 | 4096 |
| `evento` | 1 (sin contar espacios de los extremos) | Sin máximo propio |
| `eventos` | 1 elemento | Sin máximo propio (lo limita el body) |
| `id_empresa` (número) | 1 | Entero seguro de JavaScript (9007199254740991) |

### 10.3 Tokens y tiempos

| Elemento | Valor por defecto |
|---|---|
| Timeout del motor hacia tu receptor | 20 segundos |
| Reintentos de entrega | 5, cada 30 segundos |
| Espera de confirmación del origen en la primera activación | 20 segundos |
| Inicio de entregas tras el registro | Hasta 30 segundos |

---

## 11. Escenarios y preguntas frecuentes

**11.1 Me da `403` `Sistema no habilitado en el motor`.** Tu `client_id` no está habilitado en el motor, o el administrador lo deshabilitó. Pasale el `client_id` y pedile que lo habilite con `PUT /admin/auth-clients/<client_id>`.

**11.2 Mi IP cambió o salgo por IPv6.** No pasa nada: el motor no filtra por IP. La IP solo se informa a cuenti-auth junto con tu petición.

**11.3 Estoy detrás de un proxy o NAT.** El motor ve la IP de salida, no la de tu máquina, y se la informa a cuenti-auth. Mandar tus propias cabeceras `X-Forwarded-For` o `X-Real-IP` no cambia nada: el motor las ignora salvo las que agrega su propio proxy de confianza.

**11.4 Mi receptor está caído.** Cada entrega se reintenta hasta 5 veces, cada 30 s (unos 2,5 minutos en total). Pasado eso, queda en la cola de fallidos y no se reenvía sola. Si la caída fue larga, pedile al equipo del motor que reprocese con los datos de la [sección 14](#14-dónde-pedir-ayuda).

**11.5 Mi receptor responde `401` o `403`.** Se reintenta, igual que un `5xx`. Si es por un token mal configurado, corregilo antes de que se agoten los reintentos. Revisá que no hayas registrado el token con la palabra `Bearer`.

**11.6 Mi receptor responde `404`.** Es permanente: la entrega va directo a la cola de fallidos. Revisá la ruta de la URL registrada (`GET /systems/me` solo muestra el origen: si dudás, volvé a fijarla con `PATCH /systems/me/delivery`).

**11.7 Mi receptor responde `500` o `503`.** Se reintenta.

**11.8 Mi receptor responde `429`.** Se reintenta a los 30 s; tu `Retry-After` se ignora.

**11.9 Mi receptor responde `302` u otra redirección.** Es permanente y la redirección no se sigue. En el registro o en el `PATCH`, el ping falla con `422` y `motivo` `<origen> responded 302`. Registrá la URL final (por ejemplo, con `https://` y la barra final correcta).

**11.10 Mi receptor tarda más de 20 s.** Es timeout y se reintenta: probablemente recibas el mismo evento varias veces. Respondé `2xx` enseguida y procesá en segundo plano.

**11.11 Cambio la URL de mi receptor.** `PATCH /systems/me/delivery` con `{"url":"…"}`. El motor hace ping a la URL nueva con tu token actual y solo guarda si responde `2xx` (`204`). Desde ese momento, todo intento nuevo va a la URL nueva. Ver los pasos en [6.2](#62-cambiar-la-url-o-el-token-de-entrega-patch-systemsmedelivery).

**11.12 Mi token de sistema venció.** El motor no emite ni renueva tokens de acceso: pedí uno nuevo a cuenti-auth (ver <https://cuenti.github.io/cuenti-auth-docs/>). Una respuesta `401` con un `motivo` de cuenti-auth lo indica.

**11.13 Se filtró mi credencial de cuenti-auth.** Pedile a la plataforma que la revoque. Mientras tanto, revisá tus suscripciones con `GET /eventos` y tu URL con `GET /systems/me` por si alguien las cambió. Si el administrador deshabilita tu `client_id`, tus llamadas dan `403` de inmediato.

**11.14 Quiero dos entornos (staging y producción).** Registrá un sistema por entorno, con nombres distintos (por ejemplo `mi-sistema-staging` y `mi-sistema`), cada uno con su `client_id` de cuenti-auth, su receptor y su token de entrega. Si cada entorno tiene su propio motor, la URL base y la habilitación del `client_id` se gestionan por separado en cada uno.

**11.15 Pierdo el acceso a cuenti-auth.** El motor no puede recuperarlo: hablá con la plataforma, que administra los clientes de cuenti-auth.

**11.16 Me da `429`.** cuenti-auth te limitó por frecuencia. Esperá los segundos del header `Retry-After` antes de reintentar y no reintentes en bucle.

**11.17 El registro dio `422` por el ping.** Mirá el `motivo`: `responded <código>` te dice qué respondió tu receptor; `failed (AbortError)` es timeout; `failed (TypeError)` es conexión rechazada, TLS inválido o error de red. Corregí y repetí: no quedó nada guardado.

**11.18 El nombre está ocupado.** `409` `El nombre ya está en uso`. Elegí otro. Si recibís `409` `Este sistema ya tiene registro de entrega`, tu `client_id` ya tiene un sistema: usá `GET /systems/me`.

**11.19 Quiero pausar todos los eventos.** No hay un interruptor global. Listá con `GET /eventos` y desactivá con `PATCH /eventos/estado` usando `eventos` por cada `id_empresa`. Las entregas pendientes de reintento se descartan. Alternativa sin perder eventos: responder `503` desde tu receptor durante una pausa corta (menos de unos 2,5 minutos); pasado ese tiempo, los eventos van a la cola de fallidos.

**11.20 Activo un evento que ya estaba activo.** `200` con el registro: el estado no cambia y solo se actualiza `updated_at`. No consulta al origen.

**11.21 Desactivo uno que no existe.** `404` `La suscripción no existe` (o ese resultado dentro de un `207` si mandaste varios). No crea nada.

**11.22 Mando 100 eventos en el arreglo.** Se aceptan, siempre que el body no pase de 100 KB. Cada evento se procesa por separado y en paralelo; vas a recibir `200` si todos salen bien o `207` con el detalle. Los duplicados se eliminan antes.

**11.23 Envío la empresa como texto.** `"123"` y `123` son equivalentes. `" 123 "` también se acepta en el body (no en la query de `GET /eventos`). `"0123"`, `"12a"`, `0` y `1.5` dan `400`. En las respuestas vuelve siempre como string.

**11.24 Mis eventos llegan duplicados.** Es esperable: la entrega es al menos una vez. Deduplicá por `Idempotency-Key`. Si los duplicados son muchos, revisá que respondas antes del timeout.

**11.25 Mis eventos llegan desordenados.** No hay garantía de orden. Ordená por los datos del evento.

**11.26 Mi sistema fue revocado.** `403` `Sistema revocado` en `/systems/me*` y `/eventos`, y no recibís entregas (las pendientes se descartan). Hablá con el equipo del motor.

**11.27 El motor responde `503`.** Es reintentable en todos los casos. Reintentá con espera creciente (por ejemplo 1 s, 2 s, 4 s…). Mirá el `message` para saber si es DNS de tu receptor, autenticación (`Autenticación no disponible`) o un fallo interno.

**11.28 La base de datos o la mensajería del motor no están disponibles.** Vas a ver `503` (`Autenticación no disponible`, `No se pudo procesar la solicitud`, `No se pudieron consultar las suscripciones`, o el `503` por evento). Reintentá más tarde.

**11.29 Recibí un `207`. ¿Qué hago?** Recorré `resultados`: cada elemento trae su `status`. Los `200` ya quedaron aplicados. Reintentá solo los `503`. Los `404` en una desactivación significan que esa suscripción no existía.

**11.30 ¿Es seguro reintentar una llamada fallida?**

| Llamada | ¿Repetir es seguro? |
|---|---|
| `POST /eventos`, `PATCH /eventos/estado` | Sí: dejan el mismo estado |
| `GET /eventos`, `GET /systems/me` | Sí |
| `PATCH /systems/me/delivery` | Sí: el resultado es el mismo y hace otro ping |
| `POST /systems/register` | Sí, pero si el primer intento llegó a crear el sistema, el segundo da `409` `Este sistema ya tiene registro de entrega`: comprobá con `GET /systems/me` |

**11.31 Mi URL de entrega apunta a una IP privada.** Se permite (`10/8`, `172.16/12`, `192.168/16`, `100.64/10`, `fc00::/7`) si el motor la alcanza.

**11.32 Mi receptor está en el mismo servidor que el motor.** No se admite: loopback y las direcciones del propio motor se rechazan con `422`.

**11.33 Recibí un `POST` con body `{}`.** Es un ping (`X-Delivery-Type: ping`). Respondé `2xx`.

**11.34 Activé un evento pero no recibo nada.** Revisá en orden: (1) `GET /eventos` muestra la suscripción con `es_activo: true` para la `id_empresa` correcta; (2) el nombre del evento coincide exactamente con el tipo que emite el origen; (3) el origen efectivamente generó eventos de ese tipo para esa empresa; (4) tu receptor no está devolviendo `4xx` (que mandan las entregas a la cola de fallidos); (5) si te registraste hace segundos, esperá hasta 30 s.

**11.35 Desactivé y reactivé: ¿recibo lo que pasó en el medio?** No. Los eventos ocurridos mientras estaba inactiva no se entregan, y las entregas que esperaban reintento al desactivar se descartaron.

**11.36 Mando `system` en el body para elegir el sistema.** `400`. El sistema siempre es el dueño del token. Para operar otro sistema, usá su credencial.

**11.37 Llamo con el método equivocado** (por ejemplo `GET /systems/register` o `PUT /eventos`). `404` `{"message":"No encontrado"}`.

**11.38 Mi token de entrega tiene espacios o caracteres especiales.** Evitalo: usá caracteres ASCII imprimibles sin espacios. Los caracteres que no son válidos en un header HTTP hacen fallar el envío (en el ping, `422` con `failed (TypeError)`).

**11.39 Quiero saber qué sistema estoy usando.** `GET /systems/me` devuelve tu nombre, tu estado y tu `client_id`.

**11.40 Llamo al API desde un navegador.** El API está pensado para llamarse desde servidores: tu token de sistema y tu clave de firma no deben exponerse en un navegador. cuenti-auth puede rechazar peticiones de navegador con `403` `Acceso denegado` (`csrf` u `origen_no_permitido`).

**11.41 Tabla de diagnóstico rápido: "me pasa X".**

| Me pasa | Causa más probable | Qué hacer |
|---|---|---|
| `404` `No encontrado` | Método o ruta equivocados (por ejemplo `GET /systems/register` o `PUT /eventos`), o un prefijo de más en la URL base | Compará con el [Apéndice A](#apéndice-a-referencia-rápida-de-endpoints) |
| `400` `Body inválido` en `/systems/*` | JSON mal formado, falta `Content-Type: application/json`, campo desconocido (el esquema es estricto), `name` fuera de `^[a-z0-9_-]{3,50}$`, URL que no es `http`/`https` | Corregí el body con el [Apéndice B](#apéndice-b-esquemas-json); el motor no dice cuál campo falló |
| `400` `Configuración de suscripción inválida` | Falta `evento`/`eventos`, falta `es_activo` en `PATCH`, `id_empresa` no es un entero positivo, o mandaste `system`/`delivery` | Revisá el arreglo `errors` ([7.9](#79-errores-de-validación-400)) |
| `400` `Body inválido` en `/eventos` | JSON que ni siquiera se puede leer (el JSON válido pero con campos incorrectos da el otro `400`) | Corregí el JSON |
| `401` `Token inválido` | Token ausente, esquema `Bearer`, falta `DPoP`, token que no es de sistema, o rechazo de cuenti-auth. Mirá el `motivo`. | Generá una prueba DPoP nueva por petición y revisá el token ([4.3](#43-qué-responde-el-motor-ante-un-problema-de-autenticación)) |
| `403` `Sistema no habilitado en el motor` | El administrador no habilitó tu `client_id` | Pasale tu `client_id` |
| `403` `Sistema sin registro de entrega` | Todavía no llamaste a `POST /systems/register` | Registrá tu sistema |
| `403` `La empresa no corresponde al token` | `id_empresa` distinto de la empresa de tu token | Usá el token de esa empresa |
| `403` `Sistema revocado` | El administrador revocó tu sistema | Hablá con el equipo del motor |
| `409` `El nombre ya está en uso` | Otro sistema tiene ese nombre | Elegí otro |
| `409` `Este sistema ya tiene registro de entrega` | Tu `client_id` ya tiene un sistema | `GET /systems/me` |
| `413` `Body demasiado grande` | Body de más de 100 KB | Partí el pedido en varios |
| `422` con `motivo` `La URL de entrega no está permitida` | La URL no es `http(s)`, trae usuario/contraseña, apunta a loopback, a `169.254.x.x` o a una IP del propio motor, o no está en la lista de hosts permitidos | Usá una URL pública o privada permitida, no el mismo servidor del motor ([3.4](#34-qué-url-de-entrega-se-acepta)) |
| `422` con `motivo` `<origen> responded <código>` | Tu receptor no respondió `2xx` al ping (incluye `3xx`, `401` por token mal configurado, `404` por ruta mal escrita) | Probá el ping a mano ([12.2](#122-recetas-con-curl)) y corregí el receptor |
| `422` con `motivo` `Request to <origen> failed (...)` | Timeout (`AbortError`), conexión rechazada, TLS inválido o red inalcanzable (`TypeError`) | Verificá que el receptor es alcanzable desde el motor, con certificado válido, y responde en menos de 20 s |
| `429` `Demasiadas solicitudes` | cuenti-auth te limitó | Esperá `Retry-After`; no reintentes en bucle (11.16) |
| `503` `No se pudo resolver el host de entrega, reintente más tarde` | El DNS del host de tu receptor no resuelve (o falla temporalmente) | Revisá el DNS y reintentá |
| `503` `Autenticación no disponible` | cuenti-auth no respondió o el motor no pudo determinar tu IP | Reintentá con espera creciente y una prueba nueva; si persiste, avisá al administrador |
| `503` en otras rutas | Falla temporal del motor o de su base de datos | Reintentá con espera creciente (11.27) |
| `201` en el registro pero no llega ningún evento | No activaste suscripciones, el nombre del evento no coincide, o pasaron menos de 30 s desde el registro | Seguí la lista de 11.34 |
| Me llegan eventos repetidos | Reintentos por timeout o por una respuesta que no fue `2xx` | Deduplicá por `Idempotency-Key` (11.24) |
| Dejaron de llegar eventos que antes llegaban | Tu receptor devolvió un `4xx` permanente (el evento fue a la cola de fallidos), cambió tu token de entrega, o tu sistema fue revocado | Revisá los logs de tu receptor y `GET /systems/me`; pedí el reproceso con los datos de la [sección 14](#14-dónde-pedir-ayuda) |

`GET /health` y `GET /ready` existen en el motor, pero son para el monitoreo de quien lo opera: no los uses como prueba de tu integración ni para saber si tu sistema está bien registrado (no dicen nada de tu sistema).

---

## 12. Puesta en marcha y recetas de prueba

### 12.1 Checklist ordenada

1. [ ] Pedí al administrador la URL base del motor (puede cambiar durante la migración: configurala como variable, no la fijes en el código).
2. [ ] Pedí a la plataforma el alta de tu sistema en cuenti-auth y guardá tu `client_id` y tu clave de firma en un gestor de secretos.
3. [ ] Pasale tu `client_id` al administrador y pedile que lo habilite (`PUT /admin/auth-clients/<client_id>`).
4. [ ] Confirmá con el administrador si hay lista de hosts permitidos para las URL de entrega y qué tipos de evento emite el origen.
5. [ ] Implementá en tu código el token de sistema y la prueba DPoP por petición ([documentación de cuenti-auth](https://cuenti.github.io/cuenti-auth-docs/)).
6. [ ] Generá un token de entrega aleatorio y largo (por ejemplo 32 bytes en base64url), sin la palabra `Bearer`, y guardalo en tu gestor de secretos.
7. [ ] Tené tu receptor listo, desplegado o local con un túnel ([12.4](#124-desarrollar-con-un-túnel)): responde `2xx` al ping, valida `Authorization`, deduplica por `Idempotency-Key`, responde en menos de 20 segundos, no redirige.
8. [ ] Verificá que tu receptor es alcanzable desde fuera de tu red, con certificado válido.
9. [ ] Llamá a `POST /systems/register`.
10. [ ] Verificá con `GET /systems/me`.
11. [ ] Activá tus eventos con `POST /eventos`, con el token de cada empresa.
12. [ ] Verificá con `GET /eventos`.
13. [ ] Provocá el evento en el ERP y revisá en tu receptor (o en la interfaz de tu túnel) los headers y el body.
14. [ ] Agendá la rotación periódica del token de entrega.

### 12.2 Recetas con curl

Definí las variables una vez:

```bash
export BASE='https://engine.example.com'
export TOKEN='<token de sistema>'
export DPOP='<prueba DPoP de esta petición>'   # generá una nueva antes de CADA llamada
```

Comprobar que llegás al motor (sin credencial responde `401` `Token inválido`):

```bash
curl -i "$BASE/eventos"
```

Registrar:

```bash
curl -i --request POST "$BASE/systems/register" \
  --header "X-Autorizacion-Sistema-Interno: $TOKEN" --header "DPoP: $DPOP" \
  --header 'Content-Type: application/json' \
  --data '{
    "name": "mi-sistema",
    "delivery": { "url": "https://tu-sistema.example/hooks/eventos", "token": "tu-token-de-entrega" }
  }'
```

Ver tu sistema:

```bash
curl -i "$BASE/systems/me" --header "X-Autorizacion-Sistema-Interno: $TOKEN" --header "DPoP: $DPOP"
```

Cambiar la URL de entrega:

```bash
curl -i --request PATCH "$BASE/systems/me/delivery" \
  --header "X-Autorizacion-Sistema-Interno: $TOKEN" --header "DPoP: $DPOP" \
  --header 'Content-Type: application/json' \
  --data '{ "url": "https://tu-sistema.example/hooks/eventos-v2" }'
```

Cambiar el token de entrega:

```bash
curl -i --request PATCH "$BASE/systems/me/delivery" \
  --header "X-Autorizacion-Sistema-Interno: $TOKEN" --header "DPoP: $DPOP" \
  --header 'Content-Type: application/json' \
  --data '{ "token": "nuevo-token-de-entrega" }'
```

Activar un evento:

```bash
curl -i --request POST "$BASE/eventos" \
  --header "X-Autorizacion-Sistema-Interno: $TOKEN" --header "DPoP: $DPOP" \
  --header 'Content-Type: application/json' \
  --data '{ "id_empresa": "123", "evento": "payment_create" }'
```

Activar varios:

```bash
curl -i --request POST "$BASE/eventos" \
  --header "X-Autorizacion-Sistema-Interno: $TOKEN" --header "DPoP: $DPOP" \
  --header 'Content-Type: application/json' \
  --data '{ "id_empresa": "123", "eventos": ["payment_create", "invoice_create"] }'
```

Desactivar:

```bash
curl -i --request PATCH "$BASE/eventos/estado" \
  --header "X-Autorizacion-Sistema-Interno: $TOKEN" --header "DPoP: $DPOP" \
  --header 'Content-Type: application/json' \
  --data '{ "id_empresa": "123", "evento": "payment_create", "es_activo": false }'
```

Listar:

```bash
curl -i "$BASE/eventos" --header "X-Autorizacion-Sistema-Interno: $TOKEN" --header "DPoP: $DPOP"
curl -i "$BASE/eventos?id_empresa=123" --header "X-Autorizacion-Sistema-Interno: $TOKEN" --header "DPoP: $DPOP"
```

Simular el ping contra tu propio receptor, antes de registrarte:

```bash
curl -i --request POST 'https://tu-sistema.example/hooks/eventos' \
  --header 'Content-Type: application/json' \
  --header 'Authorization: Bearer tu-token-de-entrega' \
  --header 'X-Delivery-Type: ping' \
  --header 'X-Contract-Version: 1' \
  --max-time 20 \
  --data '{}'
```

Tiene que responder `2xx` sin redirigir. Tené en cuenta que esta prueba sale desde tu máquina; el ping real sale desde el motor.

Simular una entrega contra tu receptor:

```bash
curl -i --request POST 'https://tu-sistema.example/hooks/eventos' \
  --header 'Content-Type: application/json' \
  --header 'Authorization: Bearer tu-token-de-entrega' \
  --header 'Idempotency-Key: TEST:erp:123:1:mi-sistema' \
  --header 'X-Event-Id: 1' \
  --header 'X-Delivery-Attempt: 1' \
  --header 'X-Delivery-Type: event' \
  --header 'X-Contract-Version: 1' \
  --data '{"id_company":123,"id_branch":0,"event":{"type":"payment_create","data":{"ref":1}}}'
```

Repetí la misma petición: tu receptor tiene que responder `2xx` sin repetir el efecto.

### 12.3 Colección de Postman

En `docs/postman/` del repositorio del motor hay:

| Archivo | Para quién | Qué es |
|---|---|---|
| `cuenti-event-engine-integracion.postman_collection.json` | **Vos (dev de un sistema)** | Colección de integración: probar tu receptor, registrar el sistema, ver tu cuenta y administrar tus suscripciones. Usa tu token de sistema y una prueba DPoP. |
| `event-engine-prod.postman_environment.json` | **Vos** | Environment con las variables de la colección de integración. |
| `cuenti-event-engine-fase2.postman_collection.json` y `event-engine-local.postman_environment.json` | Equipo del motor | Pruebas de QA y administración (clientes de cuenti-auth; necesitan la clave de administrador). **No las uses.** |

**Preparación (una vez):**

1. Importá la colección de integración y el environment `Event Engine · prod`, y seleccionalo.
2. Completá las variables del environment:

| Variable | Qué poner |
|---|---|
| `baseUrl` | La URL base del motor que te dio el administrador. Puede cambiar (por ejemplo de IP a dominio) cuando termine la migración: es la única variable que tocás en ese caso. |
| `system_token` | Tu token de sistema de cuenti-auth. |
| `dpop_proof` | Una prueba DPoP **nueva para cada petición**. Postman no puede firmarla: la generás con tu clave y la pegás antes de enviar. |
| `systemName` | El nombre de tu sistema: minúsculas, números, `-` y `_`, de 3 a 50 caracteres. |
| `deliveryUrl` | La URL **pública** de tu receptor o de tu túnel (ver [12.4](#124-desarrollar-con-un-túnel)). |
| `deliveryToken` | El token que tu receptor exige en `Authorization: Bearer`, sin la palabra `Bearer`. |
| `idEmpresa`, `evento`, `evento2` | La empresa de tu token y los tipos de evento que querés recibir. Los tipos válidos te los da el administrador. |

Las peticiones al motor llevan `X-Autorizacion-Sistema-Interno: {{system_token}}` y `DPoP: {{dpop_proof}}`.

**Orden de uso:**

1. **Carpeta 1** (antes de registrar): `1.1` y `1.2` envían un ping y un evento de ejemplo a tu receptor para comprobar que responde `2xx`, sin redirigir. Si fallan acá, el registro va a fallar.
2. **`2.1 Registrar mi sistema`**: el motor valida tu token, hace un ping a `deliveryUrl` y, si responde `2xx`, crea el sistema (`201` con `name`).
3. **`4.1 Activar un evento`** (o `4.2`): suscribe tu sistema a `evento` para `idEmpresa`.
4. Provocá el evento en el ERP y mirá la petición llegar a tu receptor o a la interfaz de tu túnel.

Después, las carpetas **3** (tu sistema: ver, cambiar URL o token de entrega) y **4** (listar, desactivar, reactivar) son las operaciones del día a día.

**Qué tener en cuenta:**

- Si falta una variable, la petición no sale y Postman muestra `Completá en el environment: …`.
- Cada petición necesita una prueba DPoP nueva en `dpop_proof`; si la reutilizás, cuenti-auth responde `401`.
- Los sistemas no se pueden borrar por la API: elegí un `systemName` que quieras conservar. Si querés probar con uno descartable, usá un nombre claro (por ejemplo `mi-sistema-prueba`) y pedile al administrador que lo dé de baja.
- `2.1` necesita que el administrador haya habilitado tu `client_id` ([3.1](#31-alta-y-habilitación-del-sistema)).
- Los tests de la colección verifican los códigos de respuesta; si uno falla, abrí la consola de Postman (`View → Show Postman Console`) para ver el cuerpo de la respuesta.

### 12.4 Desarrollar con un túnel

No necesitás desplegar nada ni levantar el motor: el motor ya está en un servidor y le entrega los eventos a una URL pública. Para desarrollar en tu máquina, exponé tu receptor local con un túnel (por ejemplo ngrok, Cloudflare Tunnel u otro que te dé una URL pública con HTTPS).

**Flujo completo:**

1. Levantá tu receptor local (el de [8.11](#811-receptor-de-referencia) sirve de base) en un puerto, por ejemplo `3000`.
2. Abrí el túnel hacia ese puerto y copiá la URL pública `https://…` que te da.
3. Probalo desde afuera con la carpeta 1 de Postman o con la receta de ping de [12.2](#122-recetas-con-curl), usando la URL del túnel como `deliveryUrl`.
4. Registrá tu sistema (`2.1`) con esa URL y activá tus eventos (`4.1`).
5. En el ERP, ejecutá la acción que genera el evento, para la empresa (`idEmpresa`) que activaste. Los tipos de evento y la acción del ERP que los dispara te los confirma el administrador del motor.
6. Mirá la entrega llegar: en la consola de tu receptor y en la interfaz de inspección de tu túnel (muestra headers y body de cada petición y permite reenviarla).

**Qué cuidar con túneles:**

- **El túnel tiene que estar encendido al registrar y al cambiar la URL**: el motor hace un ping antes de guardar. Si no responde `2xx`, recibís `422`.
- **Si el túnel cambia de URL al reiniciarlo** (es lo habitual en los planes gratuitos), ejecutá `PATCH /systems/me/delivery` (`3.2` en Postman) con la nueva. No hace falta volver a registrarte.
- **Si el túnel está apagado cuando llega un evento**, el proveedor suele responder con un error propio. Un `4xx` distinto de `401`, `403`, `408` y `429` (por ejemplo `404`) es un fallo **permanente** para el motor: el evento no se reintenta y va a la cola de fallidos. Un `5xx` sí se reintenta. Mantené el túnel encendido mientras esperás el evento y confirmá con el administrador cómo reenviar un evento fallido.
- **Sin redirecciones**: usá la URL `https://` final del túnel. Un `3xx` (por ejemplo de `http` a `https`) cuenta como fallo permanente.
- **Respondé rápido**: el motor espera hasta 20 s por defecto, contando la latencia del túnel. Respondé `2xx` y procesá en segundo plano.
- **Deduplicá por `Idempotency-Key`**: una entrega puede llegar más de una vez.
- **El token de entrega** que pongas en `deliveryToken` es el que tu receptor local tiene que validar; no lo reutilices en producción.
- **Datos reales**: lo que llega es información del ERP. No dejes la URL del túnel ni sus logs a la vista de terceros.

---

## 13. Apéndices

### Apéndice A. Referencia rápida de endpoints

| Método | Ruta | Auth | Body | Éxito | Errores propios |
|---|---|---|---|---|---|
| `POST` | `/systems/register` | Token de sistema + DPoP | `{name, delivery:{url, token}, is_cache?}` | `201 {name}` | `400`, `409`, `413`, `422`, `503` |
| `GET` | `/systems/me` | Token de sistema + DPoP | | `200 {name, status, client_id, delivery:{origin}}` | `403` sin registro de entrega, `503` |
| `PATCH` | `/systems/me/delivery` | Token de sistema + DPoP | `{url?, token?}` (al menos uno) | `204` | `400`, `422`, `503` |
| `POST` | `/eventos` | Token de sistema + DPoP | `{id_empresa, evento?, eventos?, es_activo?}` | `200` o `207` | `400`, `403` empresa, `404`, `503` |
| `PATCH` | `/eventos/estado` | Token de sistema + DPoP | `{id_empresa, evento?, eventos?, es_activo}` | `200` o `207` | `400`, `403` empresa, `404`, `503` |
| `GET` | `/eventos?id_empresa=` | Token de sistema + DPoP | | `200 {suscripciones:[…]}` | `400`, `403` empresa, `503` |

Comunes a todas: `400`/`413` por JSON, `404` ruta, `500`. Comunes a las que autentican: `401` token inválido, `403` `Sistema no habilitado en el motor`, `429` con `Retry-After`, `503` autenticación no disponible. Comunes a todas menos `register`: `403` `Sistema sin registro de entrega` o `Sistema revocado`.

Todos los bodies de petición y respuesta son JSON (`Content-Type: application/json`). Las respuestas de error siempre llevan `message`.

### Apéndice B. Esquemas JSON

Los esquemas siguen JSON Schema (draft 2020-12). Son descriptivos: la autoridad es el comportamiento documentado en las secciones anteriores.

**`POST /systems/register`, request:**

```json
{
  "type": "object",
  "additionalProperties": false,
  "required": ["name", "delivery"],
  "properties": {
    "name": { "type": "string", "pattern": "^[a-z0-9_-]{3,50}$" },
    "is_cache": { "type": "boolean" },
    "delivery": {
      "type": "object",
      "additionalProperties": false,
      "required": ["url", "token"],
      "properties": {
        "url": { "type": "string", "maxLength": 2048, "format": "uri", "pattern": "^[hH][tT][tT][pP][sS]?:" },
        "token": { "type": "string", "minLength": 1, "maxLength": 4096 }
      }
    }
  }
}
```

**`POST /systems/register`, response `201`:**

```json
{
  "type": "object",
  "required": ["name"],
  "properties": {
    "name": { "type": "string" }
  }
}
```

**`GET /systems/me`, response `200`:**

```json
{
  "type": "object",
  "required": ["name", "status", "client_id", "delivery"],
  "properties": {
    "name": { "type": "string" },
    "status": { "type": "string", "enum": ["active", "revoked"] },
    "client_id": { "type": ["string", "null"] },
    "delivery": {
      "type": "object",
      "required": ["origin"],
      "properties": { "origin": { "type": "string" } }
    }
  }
}
```

**`PATCH /systems/me/delivery`, request:**

```json
{
  "type": "object",
  "additionalProperties": false,
  "minProperties": 1,
  "properties": {
    "url": { "type": "string", "maxLength": 2048, "format": "uri", "pattern": "^[hH][tT][tT][pP][sS]?:" },
    "token": { "type": "string", "minLength": 1, "maxLength": 4096 }
  }
}
```

**`POST /eventos` y `PATCH /eventos/estado`, request** (en `PATCH`, `es_activo` es obligatorio):

```json
{
  "type": "object",
  "additionalProperties": false,
  "required": ["id_empresa"],
  "anyOf": [{ "required": ["evento"] }, { "required": ["eventos"] }],
  "properties": {
    "id_empresa": {
      "oneOf": [
        { "type": "integer", "minimum": 1, "maximum": 9007199254740991 },
        { "type": "string", "pattern": "^\\s*[1-9][0-9]*\\s*$" }
      ]
    },
    "evento": { "type": "string", "pattern": "\\S" },
    "eventos": { "type": "array", "minItems": 1, "items": { "type": "string", "pattern": "\\S" } },
    "es_activo": { "type": "boolean", "default": true }
  }
}
```

**Registro de suscripción** (respuesta de un evento y elementos de `suscripciones`):

```json
{
  "type": "object",
  "required": ["id_empresa", "evento", "system", "es_activo", "created_at", "updated_at"],
  "properties": {
    "id_empresa": { "type": "string", "pattern": "^[1-9][0-9]*$" },
    "evento": { "type": "string" },
    "system": { "type": "string" },
    "es_activo": { "type": "boolean" },
    "created_at": { "type": "string", "format": "date-time" },
    "updated_at": { "type": "string", "format": "date-time" }
  }
}
```

**Resultado por evento fallido** (`404` o `503`, solo o dentro de `resultados`):

```json
{
  "type": "object",
  "required": ["id_empresa", "evento", "system", "message"],
  "properties": {
    "id_empresa": { "type": "string" },
    "evento": { "type": "string" },
    "system": { "type": "string" },
    "message": {
      "type": "string",
      "enum": [
        "La suscripción no existe",
        "No se pudo confirmar la configuración; puede reintentar la solicitud"
      ]
    }
  }
}
```

**Respuesta de varios eventos (`200` o `207`):**

```json
{
  "type": "object",
  "required": ["resultados"],
  "properties": {
    "resultados": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["status", "body"],
        "properties": {
          "status": { "type": "integer", "enum": [200, 404, 503] },
          "body": { "type": "object" }
        }
      }
    }
  }
}
```

**Body de una entrega (lo que recibe tu receptor):**

```json
{
  "type": "object",
  "required": ["id_company", "event"],
  "additionalProperties": true,
  "properties": {
    "id_company": { "type": "integer", "minimum": 1 },
    "id_branch": {},
    "event": {
      "type": "object",
      "required": ["type", "data"],
      "additionalProperties": true,
      "properties": {
        "type": { "type": "string", "minLength": 1 },
        "data": { "type": "object" }
      }
    }
  }
}
```

**Respuestas de error generales** (todas las de error salvo los resultados por evento `404`/`503` de `/eventos`):

```json
{
  "type": "object",
  "required": ["message"],
  "properties": {
    "message": { "type": "string" },
    "motivo": { "type": "string" },
    "errors": { "type": "array" }
  }
}
```

`motivo` solo aparece en los `422` y `errors` solo en el `400` de `/eventos`.

### Apéndice C. Historial y compatibilidad

**Contrato v1.** Es la única versión del contrato de entregas. Todas las entregas y pings llevan `X-Contract-Version: 1`. Si en el futuro cambia el contrato, el valor de ese header lo va a indicar.

**Si venís de la versión anterior del motor:**

| Antes | Ahora |
|---|---|
| El motor tenía credenciales propias para los sistemas | La identidad la maneja cuenti-auth: cada llamada lleva un token de sistema y una prueba DPoP ([sección 4](#4-autenticación)). No hay coexistencia: las credenciales anteriores ya no se aceptan. |
| Alta con una credencial que daba el administrador | La plataforma da de alta el sistema en cuenti-auth, el administrador habilita su `client_id` y el sistema llama a `POST /systems/register` ([3.1](#31-alta-y-habilitación-del-sistema)). |
| Los sistemas existentes recibieron credenciales del administrador | Los sistemas existentes se vincularon a su `client_id` con un script del administrador. Conservan su nombre, sus suscripciones y sus colas. |
| `/eventos` aceptaba cualquier `id_empresa` del sistema | `id_empresa` tiene que ser la empresa del token (`403` si no) |
| Rutas `/failsafe/*` con el header `X-Failsafe-Key` | Retiradas: responden `404`. `failsafe` y `failsafe_sesion` son sistemas comunes que usan `/eventos` con su propio `client_id`. |
| `GET /failsafe/suscripciones` | `GET /eventos` |
| Suscripción con metadatos `delivery` | Sin `delivery`: un body con `delivery` responde `400`. Todos los sistemas reciben el mismo contrato. |

---

## 14. Dónde pedir ayuda

Escribile al administrador o al equipo del motor por el canal que te hayan indicado.

**Incluí siempre:**

| Dato | Ejemplo |
|---|---|
| Nombre de tu sistema | `mi-sistema` |
| Entorno | producción |
| Método y ruta | `POST /eventos` |
| Código de estado | `503` |
| Body completo de la respuesta | `{"message":"Autenticación no disponible"}` |
| Fecha y hora con zona horaria | `2026-10-26 15:04:05 UTC` |
| Body que enviaste, sin secretos | `{"id_empresa":"123","evento":"payment_create"}` |
| Para problemas de entrega | `X-Event-Id`, `Idempotency-Key`, `X-Delivery-Attempt` y la respuesta que dio tu receptor |
| Tu `client_id`, si es un problema de autenticación | El que te dio la plataforma (no es un secreto) |
| El `motivo` de la respuesta, si lo hay | `dpop` |

**Nunca incluyas:** tu token de sistema, una prueba DPoP, tu clave de firma, tu token de entrega ni headers `Authorization` sin censurar. Si los compartiste por error, pedí que revoquen tu credencial en cuenti-auth, rotá tu token de entrega (`PATCH /systems/me/delivery`) y avisá.
