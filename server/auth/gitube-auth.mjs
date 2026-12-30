#!/usr/bin/env node
/**
 * gitube's sign-in helper: the one step of "Sign in with GitHub" a browser cannot do itself.
 *
 * GitHub hands a signed-in visitor back to gitube with a one-time code. Turning that code into a
 * token takes the GitHub App's client secret, which cannot live in the page, and GitHub's token
 * endpoint does not answer browsers anyway (no CORS). So the page posts the code here, this
 * posts it on to GitHub with the secret, and the token goes straight back to the page. The same
 * goes for refreshing a token that is about to expire.
 *
 * What it keeps: nothing. No database, no files, no cookies, no sessions. Tokens and codes are
 * never logged; a log line is the route, the status and the time taken.
 *
 * Plain Node (18 or later), no dependencies, so the VPS runs this one file as it is
 * (deploy/systemd/gitube-auth.service). It listens on 127.0.0.1 only; nginx passes /auth/ to it
 * (deploy/nginx/gitube.conf). Configured by environment (/etc/gitube-auth.env on the VPS):
 *   GITHUB_CLIENT_ID      the GitHub App's client ID
 *   GITHUB_CLIENT_SECRET  one of its client secrets
 *   ALLOWED_ORIGINS       comma-separated origins allowed to post here (the site, and
 *                         http://localhost:5173 for local development if wanted)
 *   PORT                  default 18787 (8787 is the portfolio API's on the VPS)
 */
import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'

export const TOKEN_URL = 'https://github.com/login/oauth/access_token'
export const MAX_BODY_BYTES = 2048
const GITHUB_TIMEOUT_MS = 10_000

const CODE = /^[A-Za-z0-9_-]{1,128}$/
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/
const REFRESH_TOKEN = /^[A-Za-z0-9_-]{1,512}$/
const ERROR_NAME = /^[a-z_]{1,64}$/

/** The fields of GitHub's answer the page needs; anything else GitHub adds stays here. */
const PASSED_ON = ['access_token', 'expires_in', 'refresh_token', 'refresh_token_expires_in', 'token_type', 'scope']

/** @param {number} status @param {Record<string, unknown>} body */
const reply = (status, body) => ({ status, body })

/**
 * Answers one request. Pure apart from `fetchImpl`, so tests drive it without a socket.
 *
 * @param {{ method: string, path: string, origin: string | undefined, contentType: string | undefined, body: string }} request
 * @param {{ clientId: string, clientSecret: string, allowedOrigins: readonly string[], fetchImpl?: typeof fetch }} config
 * @returns {Promise<{ status: number, body: Record<string, unknown> }>}
 */
export async function handle(request, config) {
  const { method, path, origin, contentType, body } = request
  if (path === '/auth/health') return method === 'GET' || method === 'HEAD' ? reply(200, { ok: true }) : reply(405, { error: 'method_not_allowed' })
  const route = path === '/auth/token' ? 'token' : path === '/auth/refresh' ? 'refresh' : null
  if (route === null) return reply(404, { error: 'not_found' })
  if (method !== 'POST') return reply(405, { error: 'method_not_allowed' })
  // A browser always sends Origin on a POST from script, so another site's page is turned away here.
  if (origin === undefined || !config.allowedOrigins.includes(origin)) return reply(403, { error: 'origin_not_allowed' })
  if (!contentType || !/^application\/json\b/i.test(contentType)) return reply(415, { error: 'json_only' })
  if (Buffer.byteLength(body) > MAX_BODY_BYTES) return reply(413, { error: 'too_large' })

  let input
  try {
    input = JSON.parse(body)
  } catch {
    return reply(400, { error: 'bad_json' })
  }
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return reply(400, { error: 'bad_json' })

  /** @type {Record<string, string>} */
  const params = { client_id: config.clientId, client_secret: config.clientSecret }
  if (route === 'token') {
    if (typeof input.code !== 'string' || !CODE.test(input.code)) return reply(400, { error: 'bad_code' })
    if (typeof input.code_verifier !== 'string' || !VERIFIER.test(input.code_verifier)) return reply(400, { error: 'bad_verifier' })
    params.code = input.code
    params.code_verifier = input.code_verifier
  } else {
    if (typeof input.refresh_token !== 'string' || !REFRESH_TOKEN.test(input.refresh_token)) return reply(400, { error: 'bad_refresh_token' })
    params.grant_type = 'refresh_token'
    params.refresh_token = input.refresh_token
  }

  let answer
  try {
    const response = await (config.fetchImpl ?? fetch)(TOKEN_URL, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': 'gitube-auth' },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
    })
    answer = await response.json()
  } catch {
    return reply(502, { error: 'github_unreachable' })
  }
  if (answer === null || typeof answer !== 'object') return reply(502, { error: 'github_unreachable' })
  // GitHub answers 200 even when it refuses, with an error field instead of a token.
  if (typeof answer.access_token !== 'string' || answer.access_token === '') {
    const error = typeof answer.error === 'string' && ERROR_NAME.test(answer.error) ? answer.error : 'refused'
    return reply(400, { error })
  }
  /** @type {Record<string, unknown>} */
  const out = {}
  for (const key of PASSED_ON) {
    const value = answer[key]
    if (typeof value === 'string' || typeof value === 'number') out[key] = value
  }
  return reply(200, out)
}

/**
 * Reads a request body, giving up past `limit` bytes.
 * @param {import('node:http').IncomingMessage} req @param {number} limit
 * @returns {Promise<string | null>} null when it was too large
 */
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0
    /** @type {Buffer[]} */
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        resolve(null)
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

/** @param {NodeJS.ProcessEnv} env */
export function configFromEnv(env) {
  const clientId = env.GITHUB_CLIENT_ID?.trim() ?? ''
  const clientSecret = env.GITHUB_CLIENT_SECRET?.trim() ?? ''
  const allowedOrigins = (env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean)
  const port = Number(env.PORT ?? 18787)
  return { clientId, clientSecret, allowedOrigins, port }
}

function main() {
  const config = configFromEnv(process.env)
  if (!config.clientId || !config.clientSecret || config.allowedOrigins.length === 0) {
    console.error('gitube-auth: set GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET and ALLOWED_ORIGINS (see the top of this file)')
    process.exit(1)
  }
  const server = createServer(async (req, res) => {
    const started = Date.now()
    const path = (req.url ?? '/').split('?')[0]
    let result
    try {
      const body = req.method === 'POST' ? await readBody(req, MAX_BODY_BYTES) : ''
      result =
        body === null
          ? reply(413, { error: 'too_large' })
          : await handle(
              { method: req.method ?? 'GET', path, origin: req.headers.origin, contentType: req.headers['content-type'], body },
              config,
            )
    } catch {
      result = reply(500, { error: 'failed' })
    }
    res.writeHead(result.status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    })
    res.end(JSON.stringify(result.body))
    // the route, the status and the time: never a body, a header or an address
    console.log(`${req.method} ${path} ${result.status} ${Date.now() - started}ms`)
  })
  server.requestTimeout = 15_000
  server.headersTimeout = 10_000
  server.listen(config.port, '127.0.0.1', () => console.log(`gitube-auth listening on 127.0.0.1:${config.port}`))
  const stop = () => server.close(() => process.exit(0))
  process.on('SIGTERM', stop)
  process.on('SIGINT', stop)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
