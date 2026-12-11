# Colecciones de Postman del motor de eventos

| Archivo | Para quién | Qué contiene |
|---|---|---|
| `cuenti-event-engine-integracion.postman_collection.json` | Equipos de sistemas que reciben eventos | Solo rutas de uso normal: probar tu receptor, registrarte, ver tu sistema y manejar tus suscripciones. |
| `cuenti-event-engine-fase2.postman_collection.json` | Solo el equipo del motor | Carpetas 1 a 4: uso normal (habilitar `client_id`, registrar, mi sistema, suscripciones). Carpeta 5 «Pruebas»: solo QA (errores, validaciones, aislamiento, controles y corte de acceso). Usa la clave de administrador. |
| `event-engine-prod.postman_environment.json` | Equipos de sistemas | Entorno de producción (`baseUrl` = `https://event-engine.cuenti.co`). |
| `event-engine-local.postman_environment.json` | Equipo del motor | Entorno local o de pruebas. |

Cada ruta tiene en su descripción qué hace, quién puede usarla, con qué credencial y qué responde. Las variables están explicadas en la descripción de cada colección.

## Credenciales

- **`/systems/*` y `/eventos`:** van con `X-Autorizacion-Sistema-Interno: {{system_token}}` y `DPoP: {{dpop_proof}}`.
  - El token es de sistema interno de cuenti-auth, en la instancia de producción `https://cta.cuenti.co/cuenti-auth`. Hay uno por empresa y dura 10 minutos.
  - La prueba DPoP es de un solo uso y Postman no puede firmarla. Antes de cada envío pega una prueba nueva, generada por tu sistema con `htm`, `htu` = `https://event-engine.cuenti.co<ruta>` sin query, y `ath`.
- **`/admin/*`:** va con `Authorization: Bearer {{adminKey}}`. Es solo para el administrador del motor.
- **Nunca guardes tokens, claves ni pruebas reales en un entorno que vayas a compartir o a subir a git.**

¿Todavía no tienes acceso? Lee [../solicitar-integracion.md](../solicitar-integracion.md).
