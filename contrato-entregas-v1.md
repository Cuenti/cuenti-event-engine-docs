# Contrato de entregas v1

Guía para quien desarrolla un sistema que recibe eventos del motor. El motor
define un único contrato; todo sistema destino se adapta a él. El motor no
conoce sistemas por nombre ni aplica reglas de negocio por destino: entrega el
evento tal como sale de la base de datos y el receptor decide qué hacer con él.

## Resumen

- El motor hace `POST` a la URL registrada del sistema, con `Authorization: Bearer <token>`.
- Cada evento se entrega **al menos una vez**. Tolerá duplicados con `Idempotency-Key`.
- Respondé `2xx` cuando el evento quedó aceptado. Cualquier otra respuesta se reintenta o falla según la tabla de más abajo.
- El motor envía además un ping de verificación al registrar o cambiar la URL o el token de tu sistema.
- Tu sistema se registra solo, por API, con su token de sistema de cuenti-auth más una prueba DPoP (sección "Registro y acceso al motor").
- La URL de entrega no puede apuntar a loopback, a metadata de nube ni al propio motor (sección "Restricciones de la URL de entrega").

## Petición de evento

```http
POST {url de entrega del sistema}
Content-Type: application/json
Authorization: Bearer <token de entrega del sistema>
Idempotency-Key: <ENVIRONMENT_CODE>:erp:<id_empresa>:<event_id>:<nombre del sistema>
X-Event-Id: <event_id>
X-Delivery-Attempt: <n>
X-Delivery-Type: event
X-Contract-Version: 1
```

| Header | Significado |
|---|---|
| `Authorization` | `Bearer` con el token de entrega de tu sistema. El motor lo descifra justo antes de enviar. |
| `Idempotency-Key` | Identifica la entrega (evento por sistema). Es estable entre reintentos y reprocesos. `<ENVIRONMENT_CODE>` es el código del entorno del motor (`DEV`, `PROD`…), por ejemplo `PROD:erp:3249:918273:mi-sistema`. Tratalo como un string opaco. |
| `X-Event-Id` | Id del evento en el origen. El mismo evento lleva el mismo id en todos los sistemas. |
| `X-Delivery-Attempt` | Número de intento de esta entrega (1 en el primer intento). |
| `X-Delivery-Type` | `event` para eventos. |
| `X-Contract-Version` | `1`. |

### Body

```json
{
  "id_company": 3249,
  "id_branch": 0,
  "event": {
    "type": "customer_update",
    "data": { "ref": 4978 }
  }
}
```

- El body es el objeto del evento tal como sale de la base de datos. No se renombran ni normalizan campos; si el evento trae campos adicionales, llegan intactos.
- `id_company`: entero positivo. Si el evento de origen no lo trae, el motor lo completa con la empresa del evento.
- `id_branch`: se envía **tal cual viene** (`0` o `null` significan "sin sucursal"). Si el evento no lo trae, no se agrega.
- `event.type`: nombre del evento. Es el único lugar donde viaja el tipo.
- `event.data`: objeto con los datos del evento.

## Petición de ping

```http
POST {url de entrega del sistema}
Content-Type: application/json
Authorization: Bearer <token de entrega>
X-Delivery-Type: ping
X-Contract-Version: 1

{}
```

Respondé `2xx` sin procesar nada. El motor envía el ping al dar de alta o
cambiar la URL o el token de un sistema, y solo guarda el cambio si respondés
`2xx`. El ping sale siempre desde el host del motor, que es el que alcanza las
URLs internas.

## Respuestas y qué hace el motor

| Respuesta | Clasificación | Qué hace el motor |
|---|---|---|
| `2xx` | Éxito | La entrega queda completada y no se reenvía. El body de la respuesta se ignora. |
| `401`, `403` | Reintentable | Reintenta. Cubre la ventana de rotación de token. |
| `408`, `429`, `5xx` | Reintentable | Reintenta. |
| Timeout, error de red, DNS o TLS | Reintentable | Reintenta. |
| Otro `4xx` o cualquier `3xx` | Permanente | Va directo a la cola `.failed`, sin consumir reintentos. |

Notas:

- Las redirecciones no se siguen: una respuesta `3xx` no es `2xx` y se trata como permanente. Registrá la URL final.
- Antes de cada envío el motor vuelve a comprobar que la suscripción siga activa y que tu sistema no esté revocado. Si no, omite la entrega (no te llega nada) y no es un error.
- `Retry-After` se ignora; los reintentos siguen el calendario del motor (`DELIVERY_RETRY_DELAY_MS`, `MAX_RETRIES`).
- Con los valores por defecto (`MAX_RETRIES` = 5, `DELIVERY_RETRY_DELAY_MS` = 30000) una entrega que siempre falla de forma reintentable se envía hasta 6 veces (el primer envío y 5 reintentos, uno cada 30 s) y después queda en `.failed`; un operador decide si reenviarla. No se reenvía sola.
- El body de tu respuesta nunca se lee, y el timeout cuenta hasta recibir los headers.

## Obligaciones del receptor

1. **Idempotencia.** La entrega es al menos una vez: puede repetirse tras un reintento, un reinicio o una respuesta perdida. Guardá el `Idempotency-Key` de lo que ya procesaste y, si llega de nuevo, respondé `2xx` sin repetir el efecto.
2. **Responder a tiempo.** El timeout por petición es `WEBHOOK_REQUEST_TIMEOUT_MS` (20000 ms por defecto, global para todos los sistemas). Si el trabajo es largo, aceptá con `2xx` y procesá en segundo plano.
3. **Responder `2xx` al ping**, sin procesar nada.
4. **Rotar el token sin corte.** Ver la sección siguiente.
5. **Eventos que no querés.** El motor no decide por reglas de negocio qué evento le sirve a cada sistema. Si recibís uno que no vas a procesar, respondé `2xx` e ignoralo. Un `4xx` (salvo los reintentables) lo manda a `.failed`.

## Restricciones de la URL de entrega

Un sistema registrado no puede convertir al motor en un proxy hacia la red
interna. La URL de entrega se comprueba al registrar el sistema, al cambiarla
con `PATCH /systems/me/delivery`, en cada ping y **en cada entrega** (con las
direcciones IP a las que resuelve el host en ese momento).

Se rechaza si el host (o cualquiera de sus IP resueltas) es:

- loopback (`127.0.0.0/8`, `::1`), `0.0.0.0/8` o `::`;
- link-local (`169.254.0.0/16`, que incluye la metadata de nube `169.254.169.254`; `fe80::/10`), y las direcciones de metadata `100.100.100.200` y `fd00:ec2::254`;
- multicast o reservadas (desde `224.0.0.0` en adelante, incluida `255.255.255.255`; `ff00::/8`);
- una IPv4 prohibida embebida en una forma IPv6 (`::ffff:127.0.0.1`, NAT64 `64:ff9b::/96`, 6to4 `2002::/16`), o un rango IPv6 de transición bloqueado entero (IPv4-compatible `::/96`, NAT64 local `64:ff9b:1::/48`);
- una dirección de las interfaces de red del propio motor.

También se rechazan URLs con usuario o contraseña y protocolos distintos de `http:`/`https:`.

Se **permiten** los rangos privados (RFC 1918: `10/8`, `172.16/12`, `192.168/16`), `100.64.0.0/10` y las direcciones ULA de IPv6 (`fc00::/7`), porque hay receptores internos legítimos.

Si el administrador definió `DELIVERY_ALLOWED_HOSTS`, solo valen los hosts de esa lista (comparación exacta del nombre de host, sin puerto).

Si la URL de un sistema deja de ser válida después del registro (por ejemplo, su DNS pasa a resolver a una IP prohibida), la entrega falla de forma permanente y el job va a la cola `.failed`; un fallo de DNS es reintentable.

Límites que conviene conocer:

- Queda una ventana pequeña de DNS rebinding entre la comprobación y la conexión: el motor no fija la conexión a la IP comprobada.
- La IP pública o de NAT del motor no se detecta como "propia" (solo se comparan las direcciones de sus interfaces).
- Las redirecciones nunca se siguen: un `3xx` cuenta como fallo permanente.

## Registro y acceso al motor

La identidad de tu sistema la maneja **cuenti-auth**, no el motor. El motor no
emite ni guarda tus tokens de sistema: valida cada petición contra cuenti-auth. No confundas el **token de sistema** con el
**token de entrega**: este último es el que el motor envía en `Authorization`
a tu receptor; el de sistema es el que vos enviás al motor. El sistema se
deduce del token: nunca va en el body y no podés ver ni tocar los datos de
otro sistema.

En los ejemplos, `https://motor.example` es la URL base del motor (la da el
equipo del motor), y `https://tu-sistema.example/hook` es tu receptor.

### 1. Alta de tu sistema

1. La plataforma registra tu sistema en cuenti-auth como cliente de tipo *sistema* y te da su `client_id`.
   (Guía paso a paso para equipos nuevos: [solicitar-integracion.md](solicitar-integracion.md).)
2. El administrador del motor habilita ese `client_id` en el panel del motor (`https://event-engine.cuenti.co/panel`). Sin este paso, todas tus llamadas dan `403 Sistema no habilitado en el motor`.
3. Tu sistema llama a `POST /systems/register` con su propio token (paso 3).

Para cortar a un sistema, el administrador deshabilita su `client_id`: sus llamadas dan `403` de inmediato.

### 2. Cómo se autentica cada llamada

Cada llamada a `/systems` y `/eventos` lleva **un token de sistema interno de cuenti-auth y una prueba DPoP**. Hay dos formas válidas (usá solo una):

- `X-Autorizacion-Sistema-Interno: <token>` y `DPoP: <prueba>`, o
- `Authorization: DPoP <token>` y `DPoP: <prueba>`.

Cómo obtener el token (aserción de cliente ES256 a `POST /token` de cuenti-auth) y cómo firmar la prueba DPoP está en la documentación pública de cuenti-auth: <https://cuenti.github.io/cuenti-auth-docs/>. La prueba DPoP es de un solo uso: generá una nueva **en cada petición**.

El motor solo acepta tokens de tipo *sistema*. Los tokens de usuario, integración, caja, etc. dan `401`.

| Código | Cuándo |
|---|---|
| `401` | Token inválido. El body trae `{ "message": "Token inválido", "motivo": "..." }`. `motivo`: `sin_credencial` (falta el token, o usaste `Authorization: Bearer` o `X-Cuenti-Integracion`), `dpop` (falta el header `DPoP`), `tipo` (el token no es de un sistema), u otro motivo que informa cuenti-auth. |
| `401` | `{ "message": "Credencial ambigua", "motivo": "ambigua" }`: mandaste las dos formas a la vez. |
| `403` | `Sistema no habilitado en el motor`: el administrador no habilitó tu `client_id`, o lo deshabilitó. |
| `403` | `Sistema sin registro de entrega` (en `/systems/me*` y `/eventos`): todavía no llamaste a `POST /systems/register`. |
| `403` | `Sistema revocado`. |
| `403` | `{ "message": "Acceso denegado", "motivo": "csrf" \| "origen_no_permitido" }`: cuenti-auth rechazó la petición por su origen. |
| `403` | `La empresa no corresponde al token` (en `/eventos`; ver el paso 5). |
| `429` | cuenti-auth te frenó. Trae el header `Retry-After` (segundos): esperá ese tiempo. |
| `503` | `Autenticación no disponible`: cuenti-auth no respondió o el motor no pudo validar. Reintentá con una prueba DPoP nueva. |

### 3. Registrar el sistema

```bash
curl --request POST 'https://motor.example/systems/register' \
  --header 'X-Autorizacion-Sistema-Interno: <token de sistema>' \
  --header 'DPoP: <prueba DPoP de esta petición>' \
  --header 'Content-Type: application/json' \
  --data '{
    "name": "mi-sistema",
    "delivery": {
      "url": "https://tu-sistema.example/hook",
      "token": "token-que-el-motor-enviara-a-tu-receptor"
    }
  }'
```

- `name`: entre 3 y 50 caracteres, solo `a-z`, `0-9`, `_` y `-`. No se puede cambiar después.
- `delivery.url`: `http` o `https`, hasta 2048 caracteres; ver "Restricciones de la URL de entrega". `delivery.token`: de 1 a 4096 caracteres, sin la palabra `Bearer` (el motor la antepone); usá ASCII imprimible, porque viaja en un header.
- `is_cache` (opcional, booleano): solo si lo mandás en `true` tu sistema recibe el flujo de `cola_eventos_erp2`: **todos** los eventos que lleguen a esa tabla, sin suscripciones ni validación de empresa, y no recibe los del flujo normal. Si no lo mandás o es `false`, nada cambia. Solo se define al registrar y no se puede cambiar después. Cualquier otro tipo (por ejemplo la cadena `"true"`) da `400`. El formato de la entrega es el mismo; la llave de idempotencia usa `erp2` en lugar de `erp`. Pedilo solo si el administrador te lo indicó.
- El body es estricto: cualquier campo adicional da `400`.
- Un `client_id` tiene como máximo **un** registro de entrega.
- Antes de guardar, el motor hace un ping a tu URL con ese token (ver "Petición de ping") y solo registra el sistema si respondés `2xx`.

Respuesta `201`:

```json
{ "name": "mi-sistema" }
```

| Código | Cuándo | Qué hacer |
|---|---|---|
| `400` | `{"message":"Body inválido"}`: JSON mal formado, falta `Content-Type: application/json`, nombre fuera de formato, URL inválida, falta algún campo o sobra uno | Corregí el body |
| `401` / `403` / `429` / `503` | Ver la tabla del paso 2 | |
| `409` | `El nombre ya está en uso` (esto revela que el nombre existe; es intencional) | Elegí otro nombre |
| `409` | `Este sistema ya tiene registro de entrega` | Tu `client_id` ya tiene un sistema; usá `PATCH /systems/me/delivery` |
| `413` | `Body demasiado grande` (más de 100 KB) | Reducí el body |
| `422` | `No se pudo verificar el sistema de entrega`, con `motivo`: `La URL de entrega no está permitida`, o el ping falló (`http://tu-sistema.example responded 500`, `Request to http://tu-sistema.example failed (TypeError)` si no hubo conexión, `… (AbortError)` si hubo timeout) | Revisá la URL y que tu receptor responda `2xx` al ping |
| `503` | `No se pudo resolver el host de entrega, reintente más tarde` (DNS) o `No se pudo procesar la solicitud` | Reintentá más tarde |

### 4. Ver tu sistema

```bash
curl 'https://motor.example/systems/me' \
  --header 'X-Autorizacion-Sistema-Interno: <token de sistema>' \
  --header 'DPoP: <prueba DPoP de esta petición>'
```

`GET /systems/me` devuelve tu nombre, estado, tu `client_id` y el **origen** de tu URL de entrega (nunca el token):

```json
{
  "name": "mi-sistema",
  "status": "active",
  "client_id": "<client_id>",
  "delivery": { "origin": "https://tu-sistema.example" }
}
```

### 5. Activar y desactivar eventos

`POST /eventos`, `PATCH /eventos/estado` y `GET /eventos` usan las mismas credenciales (token de sistema y DPoP). **El body no lleva `system`** (un body con `system` o cualquier campo desconocido da `400`): las suscripciones son siempre las de tu sistema.

**La empresa sale del token.** El `id_empresa` del body (o de `?id_empresa=` en `GET`) debe ser igual a la empresa de tu token; si no, el motor responde `403 La empresa no corresponde al token` y no aplica nada. Sin excepciones: un sistema que atiende varias empresas usa un token de cada una. `GET /eventos` sin `id_empresa` lista tus suscripciones de todas las empresas.

```bash
curl --request POST 'https://motor.example/eventos' \
  --header 'X-Autorizacion-Sistema-Interno: <token de sistema>' \
  --header 'DPoP: <prueba DPoP de esta petición>' \
  --header 'Content-Type: application/json' \
  --data '{ "id_empresa": "123", "evento": "payment_create", "es_activo": true }'

curl --request PATCH 'https://motor.example/eventos/estado' \
  --header 'X-Autorizacion-Sistema-Interno: <token de sistema>' \
  --header 'DPoP: <prueba DPoP de esta petición>' \
  --header 'Content-Type: application/json' \
  --data '{ "id_empresa": "123", "evento": "payment_create", "es_activo": false }'

curl 'https://motor.example/eventos?id_empresa=123' \
  --header 'X-Autorizacion-Sistema-Interno: <token de sistema>' \
  --header 'DPoP: <prueba DPoP de esta petición>'
```

`GET /eventos` lista tus suscripciones (activas o no) como
`{ "suscripciones": [{ id_empresa, evento, system, es_activo, created_at, updated_at }] }`;
`id_empresa` es opcional y, si lo mandás, debe ser un entero positivo (`400` si no).
Los detalles de activación (cuerpos, errores y límites) están en la sección 7 de la [guía del desarrollador](guia-desarrollador.md#7-suscripciones-a-eventos).

### 6. Cambiar la URL o el token de entrega

```bash
curl --request PATCH 'https://motor.example/systems/me/delivery' \
  --header 'X-Autorizacion-Sistema-Interno: <token de sistema>' \
  --header 'DPoP: <prueba DPoP de esta petición>' \
  --header 'Content-Type: application/json' \
  --data '{ "token": "nuevo-token-de-entrega" }'
```

Body: `url` y/o `token` (al menos uno; estricto). El motor comprueba la URL, hace
ping con los valores resultantes y **solo guarda si responde `2xx`**. Respuesta
`204` sin body. Errores: `400` (body inválido), `422` (URL no permitida o ping
sin `2xx`, igual que en el registro), `503` (DNS u otro fallo). Los eventos en
vuelo usan el valor nuevo en su siguiente intento. Para no cortar entregas,
seguí los pasos de "Rotación de token sin corte".

Rotar tu token de sistema no es asunto del motor: pedí uno nuevo a cuenti-auth cuando lo necesites.

## Rotación de token sin corte

El motor lee el token de entrega al momento de cada envío, así que un cambio
aplica de inmediato, también a los reintentos de eventos en vuelo. Para rotar
sin perder eventos:

1. Hacé que tu receptor acepte **el token viejo y el nuevo** a la vez.
2. Actualizá el token de entrega de tu sistema en el motor con `PATCH /systems/me/delivery` (ver "Registro y acceso al motor"); el motor hace ping con el token nuevo antes de guardarlo.
3. Cuando ya no lleguen peticiones con el token viejo, retiralo de tu receptor.

Los `401`/`403` son reintentables justamente para absorber el desfase entre
cambiar el token en el motor y en tu receptor, pero no dependas de eso: aceptar
ambos tokens evita reintentos innecesarios.

## Ejemplo: evento `customer_update`

Petición que recibe tu endpoint (token de ejemplo):

```http
POST /hooks/cuenti HTTP/1.1
Host: receptor.example.com
Content-Type: application/json
Authorization: Bearer <token>
Idempotency-Key: PROD:erp:3249:918273:mi-sistema
X-Event-Id: 918273
X-Delivery-Attempt: 1
X-Delivery-Type: event
X-Contract-Version: 1

{"id_company":3249,"id_branch":0,"event":{"type":"customer_update","data":{"ref":4978}}}
```

Respuesta esperada:

```http
HTTP/1.1 200 OK
```

Cualquier `2xx` sirve; el body se ignora. Si el mismo `Idempotency-Key` llega
otra vez (por ejemplo `X-Delivery-Attempt: 2`), respondé `200` sin repetir el
efecto.
