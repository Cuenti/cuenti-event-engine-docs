/**
 * Referencia (Node ≥ 20, TypeScript, sin dependencias): receptor del contrato de entregas v1.
 * Adáptalo a tu framework (Express, Fastify, NestJS, Laravel, Spring…): la lógica es la misma.
 *
 *   DELIVERY_TOKENS=<token1>[,<token2 durante una rotación>] node receptor.ts
 */
import { timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage } from 'node:http'

const RUTA = '/eventos'
const TOKENS = (process.env['DELIVERY_TOKENS'] ?? '').split(',').map((t) => t.trim()).filter(Boolean)
if (TOKENS.length === 0) throw new Error('Define DELIVERY_TOKENS')

type Evento = { id_company: number; id_branch?: number | null; event: { type: string; data: Record<string, unknown> } }

function igual(a: string, b: string): boolean {
    const x = Buffer.from(a)
    const y = Buffer.from(b)
    return x.length === y.length && timingSafeEqual(x, y)
}

function autorizado(header: string | undefined): boolean {
    const presentado = /^Bearer (.+)$/.exec(header ?? '')?.[1]
    return presentado !== undefined && TOKENS.some((t) => igual(presentado, t))
}

/**
 * Idempotencia. En producción usa almacenamiento persistente (tabla con índice único en la
 * clave, o Redis con TTL de varios días) y regístrala en la misma transacción que el efecto.
 */
const procesados = new Set<string>()

async function procesar(evento: Evento): Promise<void> {
    // Aquí va la lógica del sistema. Si tarda, encólala y responde 2xx enseguida.
    console.log(`evento ${evento.event.type} empresa ${evento.id_company}`)
}

async function leerBody(req: IncomingMessage): Promise<string> {
    const partes: Buffer[] = []
    let total = 0
    for await (const parte of req) {
        total += (parte as Buffer).length
        if (total > 1024 * 1024) throw new Error('body demasiado grande')
        partes.push(parte as Buffer)
    }
    return Buffer.concat(partes).toString('utf8')
}

createServer(async (req, res) => {
    const responder = (status: number) => {
        res.writeHead(status, { 'content-type': 'application/json' })
        res.end('{}')
    }
    try {
        if (req.method !== 'POST' || new URL(req.url ?? '/', 'http://x').pathname !== RUTA) return responder(404)
        if (!autorizado(req.headers['authorization'])) return responder(401) // reintentable: cubre rotaciones
        if (req.headers['x-delivery-type'] === 'ping') return responder(200) // verificación: no procesar

        const evento = JSON.parse(await leerBody(req)) as Evento
        if (typeof evento?.event?.type !== 'string') return responder(400) // permanente: va a .failed

        const clave = String(req.headers['idempotency-key'] ?? '')
        if (clave !== '' && procesados.has(clave)) return responder(200) // duplicado: no repetir

        await procesar(evento)
        if (clave !== '') procesados.add(clave) // solo lo aceptado
        return responder(200)
    } catch (error) {
        console.error('error procesando la entrega:', error instanceof Error ? error.message : error)
        return responder(503) // reintentable
    }
}).listen(Number(process.env['PORT'] ?? 4000))
