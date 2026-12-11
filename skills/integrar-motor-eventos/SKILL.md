---
name: integrar-motor-eventos
description: Guía para integrar un sistema con el motor de eventos de Cuenti (recibir eventos del ERP por webhook). Úsala cuando un desarrollador quiera recibir eventos de Cuenti, pedir acceso al motor de eventos, autenticarse con cuenti-auth (sistema interno, DPoP), registrar su sistema, suscribirse a eventos como invoice_create, o implementar el receptor del contrato de entregas v1.
---

# Integrar un sistema con el motor de eventos de Cuenti

Acompañas a un desarrollador para que su sistema **reciba eventos del ERP de Cuenti** (facturas, clientes, inventario…). Lo guías de punta a punta: pedir acceso, autenticarse, implementar el receptor, registrarse, suscribirse y probar. Escribes el código en **su** proyecto y en **su** lenguaje. El código de `referencia/` es TypeScript probado en producción: tradúcelo si hace falta.

## Reglas que no se negocian

1. **La llave privada nunca sale del servidor del sistema.** No la pegues en el chat, no la subas a git y no la mandes a Cuenti. Va en un archivo con permisos 600, dentro de una carpeta 700, y su ruta está en `.gitignore`.
2. **No inventes credenciales ni datos.** `client_id`, código de enrolamiento, `id_empresa` y URL pública salen del dev o de plataforma. Si falta uno, pídelo.
3. **Producción es `https://cta.cuenti.co/cuenti-auth`.** `auth.cuenti.co` es un sandbox: un sistema enrolado ahí no existe en producción.
4. **Cada petición al motor lleva una prueba DPoP nueva.** Las pruebas son de un solo uso, también en los reintentos.
5. **Un token por empresa.** El `id_empresa` de las suscripciones siempre es la empresa del token.
6. **El receptor es idempotente.** La entrega es *al menos una vez*: un `Idempotency-Key` repetido se responde `2xx` sin repetir el efecto.
7. **Nunca loguees** tokens, pruebas DPoP, la llave ni el token de entrega.

## Datos fijos

| Qué | Valor |
|---|---|
| cuenti-auth (producción) | `https://cta.cuenti.co/cuenti-auth` |
| Motor de eventos (URL pública, la que se firma en DPoP) | `https://event-engine.cuenti.co` |
| Algoritmo | ES256 (EC P-256) |
| Vida del token | 600 s; renovar ~30 s antes |
| Documentación de cuenti-auth | https://cuenti.github.io/cuenti-auth-docs/ |

## Flujo (sigue este orden y marca el avance)

### Paso 0 · Entender el caso

Pregunta y anota:
- el lenguaje y el framework del sistema, y dónde corre (servidor, contenedor);
- qué eventos necesita (`invoice_create`, `customer_update`…) y de qué empresas (`id_empresa`);
- si ya existía en el motor antes de cuenti-auth. Si es así, **no se registra de nuevo**: se enlaza (paso 5b);
- la URL pública donde recibirá los eventos. Debe ser alcanzable desde internet, `http` o `https`, sin usuario ni contraseña, y no puede ser loopback, link-local ni de metadata de nube.

### Paso 1 · Pedir el alta en cuenti-auth

El dev se lo pide a **plataforma** (administración de cuenti-auth). Prepárale este mensaje:

```text
Asunto: Alta de sistema interno en cuenti-auth (producción, cta) para el motor de eventos

Nombre del sistema (client_id sugerido): <nombre-corto>
Instancia: https://cta.cuenti.co/cuenti-auth
Uso: llamar al motor de eventos (https://event-engine.cuenti.co)
Empresas: <lista de id_empresa>   (pedir "todas" solo si es integrador o proxy, y justificarlo)
IP pública de salida del servidor (opcional, recomendado): <ip>
Responsable técnico: <nombre y contacto>
```

Plataforma genera en la consola un **código de enrolamiento de un solo uso, que vence a los 15 minutos**. El dev debe tener listo el paso 2 antes de pedirlo.

### Paso 2 · Enrolar la llave (en el servidor del sistema)

El sistema crea su propia llave EC P-256 y la registra con el código. Usa `referencia/cuenti-auth.ts` (`generarLlave` + `enrolar`):

```
POST https://cta.cuenti.co/cuenti-auth/enroll
Content-Type: application/json

{ "codigo": "<código>", "jwk": { "kty":"EC","crv":"P-256","x":"…","y":"…" },
  "nombre": "<nombre>", "datos_equipo": { "host": "<hostname>", "plataforma": "linux" } }

→ 201 { "client_id": "<client_id>", "tipo": "sistema", "empresas": …, "id_empresa": … }
```

- Si la respuesta no es 201, **borra la llave recién creada** y muestra el error.
- Guarda el `client_id` **exacto** que devuelve: es el que se usa en todo lo demás.
- Después plataforma pulsa «Editar» en la consola y fija empresas e IPs. Revisa que no quede con «todas» si no hace falta.

### Paso 3 · Pedir la autorización en el motor

Sin este paso todas las llamadas responden `403 Sistema no habilitado en el motor`. El dev se lo pide al **administrador del motor**, que lo autoriza en el panel `https://event-engine.cuenti.co/panel` («Sistemas autorizados»). Mensaje:

```text
Asunto: Autorizar client_id en el motor de eventos

client_id (exacto): <client_id>
Empresas en cuenti-auth: lista | todas
Nombre del sistema en el motor (name, ^[a-z0-9_-]{3,50}$, inmutable): <name>
URL de entrega: <https://…/ruta>
¿Ya estaba registrado antes de cuenti-auth? no | sí, con name <name>   (si sí: pedir «Enlazar sistema»)
```

### Paso 4 · Implementar el cliente de cuenti-auth + DPoP

Implementa en el sistema (ver `referencia/cuenti-auth.ts`):

1. **Client assertion.** Es un JWT ES256 con header `{alg:"ES256",typ:"JWT"}` y estos claims:
   - `iss` y `sub`: el `client_id`;
   - `aud`: `https://cta.cuenti.co/cuenti-auth/token`;
   - `iat`;
   - `exp`: como máximo `iat + 60`;
   - `jti`: aleatorio.
2. **Prueba DPoP.** Es un JWT ES256 con header `{typ:"dpop+jwt",alg:"ES256",jwk:<pública>}` y estos claims:
   - `jti`;
   - `htm`: el método en mayúsculas;
   - `htu`: la URL **sin query ni fragmento**;
   - `iat`;
   - `ath = base64url(SHA-256(access_token))`, solo cuando acompaña un token.
   - Firma en formato **IEEE P1363 (r‖s, 64 bytes)**, no DER. Es el error más común.
3. **Token.** Se pide con `POST {auth}/token`, `application/x-www-form-urlencoded`:
   - campos: `grant_type=client_credentials`, `client_assertion_type=urn:ietf:params:oauth:client-assertion-type:jwt-bearer`, `client_assertion` e `id_empresa`;
   - header `DPoP`, sin `ath`;
   - respuesta: `{access_token, token_type:"DPoP", expires_in:600}`.
4. **Caché.** Un token por empresa, en memoria. Se renueva cuando le quedan menos de 30 s. Ante un `401` del motor, descarta el token y reintenta **una vez**.
5. **Llamadas al motor.** Cada una lleva `X-Autorizacion-Sistema-Interno: <token>` y `DPoP: <prueba nueva>`. La prueba firma `htu = https://event-engine.cuenti.co<ruta>` y lleva `ath`. No envíes además `Authorization`: con las dos formas el motor responde `401 ambigua`.

**Verificación del paso:** pedir un token para una empresa del alta debe dar 200. Si da `invalid_client`, revisa el `client_id`, la llave, el reloj del servidor y el `aud`.

### Paso 5a · Implementar el receptor (contrato de entregas v1)

Endpoint `POST <ruta de entrega>` (ver `referencia/receptor.ts`):

| Entrada | Qué hacer |
|---|---|
| `Authorization: Bearer <token de entrega>` | Compararlo en tiempo constante. Aceptar **varios** tokens para poder rotar. Si no coincide → `401`. |
| `X-Delivery-Type: ping`, body `{}` | Responder `2xx` sin procesar. El motor lo envía al registrar o al cambiar la entrega. |
| `X-Delivery-Type: event` | El body es `{ id_company, id_branch?, event: { type, data } }`, tal como sale del ERP, y puede traer campos extra. |
| `Idempotency-Key` | Si ya se procesó, responder `2xx` sin repetir. Guardarlo **solo** cuando se aceptó. |
| `X-Event-Id`, `X-Delivery-Attempt` | Útiles para logs. |

Qué responder:
- `2xx` significa entregado.
- `401`, `403`, `408`, `429`, `5xx`, timeout o error de red: el motor reintenta, hasta 6 envíos uno cada 30 s, y luego lo manda a `.failed`.
- Cualquier otro `4xx` o un `3xx`: va directo a `.failed`.
- Las redirecciones no se siguen.

Tiempo de respuesta: menos de 20 s. Si el trabajo es largo, aceptar con `2xx` y procesar en segundo plano.

Eventos que el sistema no usa: responder `2xx` e ignorarlos.

El **token de entrega** lo elige el dev, por ejemplo con `openssl rand -hex 32`, y lo guarda como secreto. Es distinto del token de cuenti-auth.

### Paso 5b · Registrar (o enlazar) el sistema

- **Sistema nuevo:** `POST /systems/register` con `{ "name", "delivery": { "url", "token" }, "is_cache"? }`, una sola vez.
  - Antes de guardar, el motor hace ping a la URL. Si el ping no responde `2xx`, el registro da `422`.
  - Respuestas: `201 {name}`, `409` (nombre en uso o `client_id` ya registrado), `422` (URL no permitida o ping fallido).
  - `is_cache` solo si se lo indicaron: recibe **todo** `cola_eventos_erp2`, sin suscripciones.
- **Sistema que ya existía:** no llamar a register. El administrador lo enlaza en el panel con «Enlazar sistema», y conserva su `name`, sus colas y sus suscripciones.
- Después: `GET /systems/me` para ver el registro, y `PATCH /systems/me/delivery` con `{url?, token?}` para cambiar la URL o rotar el token (el motor hace ping antes).

### Paso 6 · Suscribirse a eventos

- `POST /eventos` con `{ "id_empresa": "<empresa del token>", "eventos": ["invoice_create"], "es_activo": true }`. Con un solo evento puede ser `"evento"`.
- `PATCH /eventos/estado` con `{ id_empresa, evento, es_activo }` para activar o desactivar.
- `GET /eventos?id_empresa=<la del token>` para listar.
- Varias empresas: una llamada por empresa, cada una con su token.
- `503` en la primera activación: el ERP no confirmó. No se guardó nada; reintenta.

### Paso 7 · Probar de punta a punta

1. Probar el receptor en local simulando al motor: un ping y un evento repetido con el mismo `Idempotency-Key` (el segundo debe salir como duplicado).
2. Pedir un token, luego `GET /systems/me` (`403 sin registro de entrega` es lo esperado antes de registrarse), registrar y suscribirse.
3. Generar el evento en el ERP para esa empresa y confirmar que llega.

## Errores del motor y qué hacer

| Respuesta | Causa | Acción |
|---|---|---|
| `401 {motivo}` | token vencido, revocado o inválido, o DPoP mala o reutilizada (`dpop`, `ambigua`, `sin_credencial`, `tipo`) | token nuevo y reintento una vez con una prueba nueva; revisar `htu`, `ath` y el formato de la firma |
| `403 Sistema no habilitado en el motor` | falta la autorización | paso 3 |
| `403 Sistema sin registro de entrega` | no se registró ni se enlazó | paso 5b |
| `403 La empresa no corresponde al token` | `id_empresa` distinto de la empresa del token | usar el token de esa empresa |
| `429` | límite de ritmo | esperar lo que diga `Retry-After` |
| `503 Autenticación no disponible` | cuenti-auth no responde | reintentar con espera creciente |

Errores de `/token`:
- `invalid_client`: assertion o llave incorrecta, o reloj desfasado.
- `invalid_dpop_proof`: prueba mal formada o reutilizada.
- `403 empresa`: la empresa no está en el alta.
- `403 ip`: la IP no está entre las redes permitidas.
- `403 apagado`: sistema suspendido.

## Lista de chequeo final

- [ ] `client_id` exacto de `cta`, no del sandbox, y llave privada con permisos 600, fuera de git.
- [ ] `client_id` autorizado en el motor por el administrador.
- [ ] Token por empresa en caché, renovado antes de los 10 min y con reintento único ante `401`.
- [ ] DPoP nueva por petición, con `htu` público sin query, `ath` y firma P1363.
- [ ] El receptor valida el Bearer en tiempo constante, responde `2xx` al ping, es idempotente y contesta en menos de 20 s.
- [ ] Registrado (o enlazado) y suscrito con el token de cada empresa.
- [ ] Ningún secreto en logs, repositorio o chat.

Más contexto para el dev: `solicitar-integracion.md` (pasos y plantillas) y `contrato-entregas-v1.md` (contrato completo) en este mismo repositorio.
