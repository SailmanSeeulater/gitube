import { describe, expect, it, vi } from 'vitest'
import { MAX_BODY_BYTES, TOKEN_URL, configFromEnv, handle, type HelperRequest } from '../server/auth/gitube-auth.mjs'

const SITE = 'https://gitube.latesailor.dev'
const VERIFIER = 'v'.repeat(43)

function config(answer: unknown = { access_token: 'ghu_abc', expires_in: 28800, refresh_token: 'ghr_def', refresh_token_expires_in: 15897600, token_type: 'bearer', scope: '' }) {
  const fetchImpl = vi.fn(async () => new Response(JSON.stringify(answer), { headers: { 'Content-Type': 'application/json' } }))
  return { clientId: 'Iv23client', clientSecret: 'shh', allowedOrigins: [SITE], fetchImpl: fetchImpl as unknown as typeof fetch, fetchMock: fetchImpl }
}

const post = (path: string, body: unknown, extra: Partial<HelperRequest> = {}): HelperRequest => ({
  method: 'POST',
  path,
  origin: SITE,
  contentType: 'application/json',
  body: typeof body === 'string' ? body : JSON.stringify(body),
  ...extra,
})

describe('gitube-auth', () => {
  it('swaps a code for a token, adding the client secret, and passes back only the token fields', async () => {
    const c = config({ access_token: 'ghu_abc', expires_in: 28800, refresh_token: 'ghr_def', refresh_token_expires_in: 99, token_type: 'bearer', extra: 'kept here' })
    const result = await handle(post('/auth/token', { code: 'abc123', code_verifier: VERIFIER }), c)
    expect(result).toEqual({
      status: 200,
      body: { access_token: 'ghu_abc', expires_in: 28800, refresh_token: 'ghr_def', refresh_token_expires_in: 99, token_type: 'bearer' },
    })
    const [url, init] = c.fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe(TOKEN_URL)
    expect(init.method).toBe('POST')
    expect(new Headers(init.headers).get('Accept')).toBe('application/json')
    expect(JSON.parse(init.body as string)).toEqual({ client_id: 'Iv23client', client_secret: 'shh', code: 'abc123', code_verifier: VERIFIER })
  })

  it('renews a token with a refresh token', async () => {
    const c = config()
    const result = await handle(post('/auth/refresh', { refresh_token: 'ghr_def' }), c)
    expect(result.status).toBe(200)
    const [, init] = c.fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(JSON.parse(init.body as string)).toEqual({ client_id: 'Iv23client', client_secret: 'shh', grant_type: 'refresh_token', refresh_token: 'ghr_def' })
  })

  it("turns away other sites' pages, other methods, other routes and other content types without asking GitHub", async () => {
    const c = config()
    expect((await handle(post('/auth/token', {}, { origin: 'https://evil.example' }), c)).status).toBe(403)
    expect((await handle(post('/auth/token', {}, { origin: undefined }), c)).status).toBe(403)
    expect((await handle(post('/auth/token', {}, { method: 'GET' }), c)).status).toBe(405)
    expect((await handle(post('/auth/nope', {}), c)).status).toBe(404)
    expect((await handle(post('/auth/token', 'code=x', { contentType: 'application/x-www-form-urlencoded' }), c)).status).toBe(415)
    expect((await handle(post('/auth/token', 'x'.repeat(MAX_BODY_BYTES + 1)), c)).status).toBe(413)
    expect((await handle(post('/auth/token', '{nope'), c)).status).toBe(400)
    expect((await handle(post('/auth/token', '[1]'), c)).status).toBe(400)
    expect(c.fetchMock).not.toHaveBeenCalled()
  })

  it('checks the code, the verifier and the refresh token before passing them on', async () => {
    const c = config()
    expect((await handle(post('/auth/token', { code: 'a b', code_verifier: VERIFIER }), c)).body).toEqual({ error: 'bad_code' })
    expect((await handle(post('/auth/token', { code: 'abc', code_verifier: 'short' }), c)).body).toEqual({ error: 'bad_verifier' })
    expect((await handle(post('/auth/token', { code: 'abc' }), c)).body).toEqual({ error: 'bad_verifier' })
    expect((await handle(post('/auth/refresh', { refresh_token: 'ghr def' }), c)).body).toEqual({ error: 'bad_refresh_token' })
    expect(c.fetchMock).not.toHaveBeenCalled()
  })

  it("passes on GitHub's refusal by name only, and says when GitHub could not be reached", async () => {
    expect(await handle(post('/auth/token', { code: 'abc', code_verifier: VERIFIER }), config({ error: 'bad_verification_code', error_description: 'expired' }))).toEqual({
      status: 400,
      body: { error: 'bad_verification_code' },
    })
    expect((await handle(post('/auth/token', { code: 'abc', code_verifier: VERIFIER }), config({ error: '<script>' }))).body).toEqual({ error: 'refused' })
    const down = { ...config(), fetchImpl: (async () => Promise.reject(new Error('offline'))) as unknown as typeof fetch }
    expect(await handle(post('/auth/token', { code: 'abc', code_verifier: VERIFIER }), down)).toEqual({ status: 502, body: { error: 'github_unreachable' } })
  })

  it('answers a health check', async () => {
    expect(await handle({ method: 'GET', path: '/auth/health', origin: undefined, contentType: undefined, body: '' }, config())).toEqual({ status: 200, body: { ok: true } })
  })

  it('reads its settings from the environment', () => {
    expect(configFromEnv({ GITHUB_CLIENT_ID: ' Iv23 ', GITHUB_CLIENT_SECRET: 's', ALLOWED_ORIGINS: `${SITE}, http://localhost:5173 ,` })).toEqual({
      clientId: 'Iv23',
      clientSecret: 's',
      allowedOrigins: [SITE, 'http://localhost:5173'],
      port: 18787,
    })
    expect(configFromEnv({}).allowedOrigins).toEqual([])
  })
})
