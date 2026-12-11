# Skills para asistentes de IA

| Skill | Para qué |
|---|---|
| [`integrar-motor-eventos/`](integrar-motor-eventos/SKILL.md) | Guía al desarrollador para integrar su sistema con el motor de eventos: pedir acceso, enrolar la llave en cuenti-auth, implementar el cliente con DPoP y el receptor del contrato v1, registrarse, suscribirse y probar. Trae código de referencia en TypeScript probado en producción (`referencia/`). |

## Instalar en Claude Code

Copia la carpeta de la skill a tu proyecto (solo ese proyecto) o a tu usuario (todos tus proyectos):

```sh
# Solo en el proyecto que se va a integrar
mkdir -p .claude/skills && cp -r <ruta a este repo>/skills/integrar-motor-eventos .claude/skills/

# O para todos tus proyectos
mkdir -p ~/.claude/skills && cp -r <ruta a este repo>/skills/integrar-motor-eventos ~/.claude/skills/
```

Luego pídele a Claude, por ejemplo: «quiero recibir los eventos invoice_create de Cuenti en este proyecto». La skill se activa sola. También puedes invocarla con `/integrar-motor-eventos`.

## Otros asistentes

Usa el prompt de [`../prompt-integracion.md`](../prompt-integracion.md): es autocontenido y sirve en ChatGPT, Copilot, Cursor, Gemini y otros. Si el asistente admite archivos, adjunta también `integrar-motor-eventos/referencia/`.
