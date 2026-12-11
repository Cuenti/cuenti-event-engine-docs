/**
 * Referencia (Node ≥ 20, TypeScript, sin dependencias): sistema interno de cuenti-auth
 * con DPoP para llamar al motor de eventos de Cuenti. Probado en producción.
 *
 * Uso típico:
 *   const llave = await cargarLlave('/ruta/segura/sistema.pem')
 *   const motor = crearClienteMotor({ llave, clientId: 'mi-sistema' })
 *   await motor.llamar('POST', '/eventos', '10627', { id_empresa: '10627', eventos: ['invoice_create'], es_activo: true })
 */
import {
    createHash,
    createPrivateKey,
    createPublicKey,
    generateKeyPairSync,
    type KeyObject,
    randomUUID,
    sign
} from 'node:crypto'
import { chmod, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { hostname } from 'node:os'
import { dirname } from 'node:path'

export const CUENTI_AUTH_URL = 'https://cta.cuenti.co/cuenti-auth'
export const MOTOR_URL = 'https://event-engine.cuenti.co'

export type JwkPublica = { kty: 'EC'; crv: 'P-256'; x: string; y: string }
export type Llave = { privada: KeyObject; jwk: JwkPublica }

const b64url = (input: Buffer | string) => Buffer.from(input).toString('base64url')
const ahora = () => Math.floor(Date.now() / 1000)

function jwkDe(privada: KeyObject): JwkPublica {
    const jwk = createPublicKey(privada).export({ format: 'jwk' })
    if (jwk.kty !== 'EC' || jwk.crv !== 'P-256' || !jwk.x || !jwk.y) throw new Error('La llave no es EC P-256')
    return { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y }
}

export async function cargarLlave(ruta: string): Promise<Llave> {
    const privada = createPrivateKey(await readFile(ruta, 'utf8'))
    return { privada, jwk: jwkDe(privada) }
}

/** Crea la llave EC P-256 (PKCS#8, archivo 600, carpeta 700). Nunca sobreescribe. */
export async function generarLlave(ruta: string): Promise<Llave> {
    if (await stat(ruta).then(() => true, () => false)) throw new Error(`Ya existe una llave en ${ruta}`)
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
    await mkdir(dirname(ruta), { recursive: true, mode: 0o700 })
    await chmod(dirname(ruta), 0o700)
    await writeFile(ruta, privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600, flag: 'wx' })
    return { privada: privateKey, jwk: jwkDe(privateKey) }
}

/** Enrola la llave con el código de un solo uso de la consola (vence en 15 min). */
export async function enrolar(opciones: { codigo: string; rutaLlave: string; nombre: string; authUrl?: string }) {
    const llave = await generarLlave(opciones.rutaLlave)
    const res = await fetch(`${opciones.authUrl ?? CUENTI_AUTH_URL}/enroll`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
            codigo: opciones.codigo,
            jwk: llave.jwk,
            nombre: opciones.nombre,
            datos_equipo: { host: hostname(), plataforma: process.platform }
        }),
        signal: AbortSignal.timeout(15_000)
    })
    const texto = await res.text()
    if (res.status !== 201) {
        await rm(opciones.rutaLlave, { force: true }) // un enrolamiento fallido no deja llave
        throw new Error(`/enroll ${res.status}: ${texto.slice(0, 300)}`)
    }
    return JSON.parse(texto) as { client_id: string; tipo: string; empresas: unknown; id_empresa: number }
}

function firmarJwt(header: object, payload: object, privada: KeyObject): string {
    const entrada = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`
    // ES256 en JWT usa r‖s (IEEE P1363), no DER.
    const firma = sign('sha256', Buffer.from(entrada), { key: privada, dsaEncoding: 'ieee-p1363' })
    return `${entrada}.${b64url(firma)}`
}

export function clientAssertion(llave: Llave, clientId: string, tokenUrl: string): string {
    const iat = ahora()
    return firmarJwt(
        { alg: 'ES256', typ: 'JWT' },
        { iss: clientId, sub: clientId, aud: tokenUrl, iat, exp: iat + 60, jti: randomUUID() },
        llave.privada
    )
}

/** Prueba DPoP de un solo uso. `htu` sin query ni fragmento; con token agrega `ath`. */
export function pruebaDpop(llave: Llave, metodo: string, url: string, accessToken?: string): string {
    const destino = new URL(url)
    const payload: Record<string, unknown> = {
        jti: randomUUID(),
        htm: metodo.toUpperCase(),
        htu: `${destino.origin}${destino.pathname}`,
        iat: ahora()
    }
    if (accessToken !== undefined) payload['ath'] = b64url(createHash('sha256').update(accessToken).digest())
    return firmarJwt({ typ: 'dpop+jwt', alg: 'ES256', jwk: llave.jwk }, payload, llave.privada)
}

export async function pedirToken(llave: Llave, clientId: string, idEmpresa: string, authUrl = CUENTI_AUTH_URL) {
    const tokenUrl = `${authUrl}/token`
    const res = await fetch(tokenUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', dpop: pruebaDpop(llave, 'POST', tokenUrl) },
        body: new URLSearchParams({
            grant_type: 'client_credentials',
            client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
            client_assertion: clientAssertion(llave, clientId, tokenUrl),
            id_empresa: idEmpresa
        }),
        redirect: 'manual',
        signal: AbortSignal.timeout(15_000)
    })
    const texto = await res.text()
    if (!res.ok) throw new Error(`cuenti-auth /token ${res.status}: ${texto.slice(0, 300)}`)
    const json = JSON.parse(texto) as { access_token: string; expires_in: number }
    return { valor: json.access_token, venceEn: Date.now() + json.expires_in * 1000 }
}

/** Cliente del motor: token por empresa en caché, DPoP nueva por petición y un reintento ante 401. */
export function crearClienteMotor(opciones: { llave: Llave; clientId: string; motorUrl?: string; authUrl?: string }) {
    const motorUrl = opciones.motorUrl ?? MOTOR_URL
    const tokens = new Map<string, { valor: string; venceEn: number }>()

    async function token(idEmpresa: string): Promise<string> {
        const actual = tokens.get(idEmpresa)
        if (actual && actual.venceEn - Date.now() > 30_000) return actual.valor
        const nuevo = await pedirToken(opciones.llave, opciones.clientId, idEmpresa, opciones.authUrl)
        tokens.set(idEmpresa, nuevo)
        return nuevo.valor
    }

    async function enviar(metodo: string, ruta: string, idEmpresa: string, body?: unknown) {
        const url = `${motorUrl}${ruta}`
        const accessToken = await token(idEmpresa)
        const headers: Record<string, string> = {
            'x-autorizacion-sistema-interno': accessToken,
            dpop: pruebaDpop(opciones.llave, metodo, url, accessToken)
        }
        if (body !== undefined) headers['content-type'] = 'application/json'
        const res = await fetch(url, {
            method: metodo,
            headers,
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            redirect: 'manual',
            signal: AbortSignal.timeout(30_000)
        })
        const texto = await res.text()
        return { status: res.status, body: texto === '' ? null : (JSON.parse(texto) as unknown) }
    }

    return {
        async llamar(metodo: string, ruta: string, idEmpresa: string, body?: unknown) {
            const primera = await enviar(metodo, ruta, idEmpresa, body)
            if (primera.status !== 401) return primera
            tokens.delete(idEmpresa)
            return enviar(metodo, ruta, idEmpresa, body)
        }
    }
}
