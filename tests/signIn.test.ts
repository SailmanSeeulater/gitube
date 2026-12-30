import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SIGN_IN_PENDING_KEY, SIGN_IN_SESSION_KEY, TOKEN_STORAGE_KEY } from '../src/storageKeys'
import { useAppStore } from '../src/store/useAppStore'
import type { SignInDeps } from '../src/auth/signIn'

vi.stubEnv('VITE_GITHUB_CLIENT_ID', 'Iv23client')
vi.stubEnv('VITE_GITHUB_APP_SLUG', 'gitube')
const signIn = await import('../src/auth/signIn')

const digest = async (text: string) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))

const NOW = 1_800_000_000_000
const HOUR = 3600 * 1000

function memoryStorage() {
  const map = new Map<string, string>()
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  }
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

interface World {
  deps: SignInDeps
  local: ReturnType<typeof memoryStorage>
  session: ReturnType<typeof memoryStorage>
  fetch: ReturnType<typeof vi.fn>
  urls: string[]
  assigned: string[]
  clock: { now: number }
}

function world(search = '', routes: Record<string, () => Response | Promise<Response>> = {}): World {
  const local = memoryStorage()
  const session = memoryStorage()
  const urls: string[] = []
  const assigned: string[] = []
  const clock = { now: NOW }
  const fetchMock = vi.fn(async (input: string) => {
    const route = routes[input]
    if (!route) throw new Error(`unexpected fetch ${input}`)
    return route()
  })
  let n = 0
  const deps: SignInDeps = {
    fetch: fetchMock as unknown as typeof fetch,
    local,
    session,
    location: { origin: 'https://gitube.latesailor.dev', pathname: '/', search, hash: '', assign: (url) => void assigned.push(url) },
    replaceUrl: (url) => void urls.push(url),
    now: () => clock.now,
    random: (bytes) => new Uint8Array(bytes).fill(++n),
    sha256: digest,
    exclusive: (fn) => fn(),
  }
  return { deps, local, session, fetch: fetchMock, urls, assigned, clock }
}

const TOKEN_ANSWER = { access_token: 'ghu_new', expires_in: 8 * 3600, refresh_token: 'ghr_next', refresh_token_expires_in: 180 * 24 * 3600 }

beforeEach(() => {
  vi.useFakeTimers()
  useAppStore.setState({ token: '' })
})

afterEach(() => {
  signIn.setSignInDeps(null)
  vi.useRealTimers()
})

describe('sign in: the pure parts', () => {
  it('reads its build settings, refusing anything that is not an id or a slug', () => {
    expect(signIn.signInConfig({ VITE_GITHUB_CLIENT_ID: ' Iv23abc ', VITE_GITHUB_APP_SLUG: 'gitube' })).toEqual({ clientId: 'Iv23abc', appSlug: 'gitube' })
    expect(signIn.signInConfig({ VITE_GITHUB_CLIENT_ID: 'a&b', VITE_GITHUB_APP_SLUG: 'Not A Slug' })).toEqual({ clientId: '', appSlug: '' })
    expect(signIn.signInConfig({})).toEqual({ clientId: '', appSlug: '' })
    expect(signIn.SIGN_IN_AVAILABLE).toBe(true)
    expect(signIn.INSTALL_URL).toBe('https://github.com/apps/gitube/installations/new')
  })

  it("builds GitHub's authorize address with PKCE", () => {
    const url = new URL(signIn.authorizeUrl({ clientId: 'Iv23client', redirectUri: 'https://gitube.latesailor.dev/', state: 'st', challenge: 'ch' }))
    expect(`${url.origin}${url.pathname}`).toBe(signIn.AUTHORIZE_URL)
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: 'Iv23client',
      redirect_uri: 'https://gitube.latesailor.dev/',
      state: 'st',
      code_challenge: 'ch',
      code_challenge_method: 'S256',
      allow_signup: 'true',
    })
  })

  it("reads GitHub's answer from the address, and takes it out again", () => {
    expect(signIn.readCallback('?code=abc&state=st')).toEqual({ kind: 'code', code: 'abc', state: 'st' })
    expect(signIn.readCallback('?error=access_denied&state=st')).toEqual({ kind: 'error', error: 'access_denied', state: 'st' })
    expect(signIn.readCallback('?code=abc')).toBeNull()
    expect(signIn.readCallback('?repo=a/b')).toBeNull()
    expect(signIn.withoutCallback('?repo=a/b&code=abc&state=st')).toBe('?repo=a%2Fb')
    expect(signIn.withoutCallback('?code=abc&state=st&error=x&error_description=y')).toBe('')
  })

  it('turns a token answer into a session with absolute expiry times', () => {
    expect(signIn.sessionFrom(TOKEN_ANSWER, NOW, 'octocat')).toEqual({
      token: 'ghu_new',
      session: { refreshToken: 'ghr_next', expiresAt: NOW + 8 * HOUR, refreshExpiresAt: NOW + 180 * 24 * HOUR, login: 'octocat' },
    })
    // a GitHub App with expiry turned off: a token that never needs renewing
    expect(signIn.sessionFrom({ access_token: 't' }, NOW, null)?.session).toEqual({ refreshToken: null, expiresAt: null, refreshExpiresAt: null, login: null })
    expect(signIn.sessionFrom({ error: 'bad' }, NOW, null)).toBeNull()
    expect(signIn.sessionFrom(null, NOW, null)).toBeNull()
  })

  it('is due for a refresh ten minutes before the token expires', () => {
    const session = { refreshToken: 'r', expiresAt: NOW + signIn.REFRESH_MARGIN_MS, refreshExpiresAt: null, login: null }
    expect(signIn.refreshDue(session, NOW - 1)).toBe(false)
    expect(signIn.refreshDue(session, NOW)).toBe(true)
    expect(signIn.refreshDue({ ...session, refreshToken: null }, NOW)).toBe(false)
  })

  it('encodes base64url without padding', () => {
    expect(signIn.base64Url(new Uint8Array([251, 255, 191]))).toBe('-_-_')
    expect(signIn.base64Url(new Uint8Array([1]))).toBe('AQ')
  })
})

describe('sign in: the trip to GitHub and back', () => {
  it('leaves for GitHub with a fresh state and challenge, remembering where to come back to', async () => {
    const w = world('?repo=junegunn/fzf&code=old&state=old')
    signIn.setSignInDeps(w.deps)
    await signIn.startSignIn()
    const pending = JSON.parse(w.session.map.get(SIGN_IN_PENDING_KEY)!)
    expect(pending).toMatchObject({ returnTo: '/?repo=junegunn%2Ffzf', startedAt: NOW })
    expect(pending.verifier).toMatch(/^[A-Za-z0-9_-]{43}$/)
    const url = new URL(w.assigned[0])
    expect(url.searchParams.get('state')).toBe(pending.state)
    expect(url.searchParams.get('code_challenge')).toBe(signIn.base64Url(await digest(pending.verifier)))
    expect(url.searchParams.get('redirect_uri')).toBe('https://gitube.latesailor.dev/')
    expect(signIn.useSignIn.getState().working).toBe(true)
  })

  async function startedWorld(routes: Record<string, () => Response | Promise<Response>>) {
    const w = world('', routes)
    signIn.setSignInDeps(w.deps)
    await signIn.startSignIn()
    const state = new URL(w.assigned[0]).searchParams.get('state')!
    const verifier = JSON.parse(w.session.map.get(SIGN_IN_PENDING_KEY)!).verifier as string
    w.deps.location.search = `?code=abc123&state=${state}`
    return { w, state, verifier }
  }

  it('swaps the code for a token, lands where the visitor left, and learns their login', async () => {
    const { w, state, verifier } = await startedWorld({
      [signIn.TOKEN_ROUTE]: () => json(200, TOKEN_ANSWER),
      'https://api.github.com/user': () => json(200, { login: 'octocat' }),
    })
    w.deps.location.search = '?repo=a/b' // where startSignIn ran is what counts; reset for clarity
    await signIn.completeSignIn({ kind: 'code', code: 'abc123', state })
    expect(w.urls).toEqual(['/'])
    const [, init] = w.fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(JSON.parse(init.body as string)).toEqual({ code: 'abc123', code_verifier: verifier })
    expect(init.credentials).toBe('omit')
    const [, userInit] = w.fetch.mock.calls[1] as unknown as [string, RequestInit]
    expect(new Headers(userInit.headers).get('Authorization')).toBe('Bearer ghu_new')
    expect(useAppStore.getState().token).toBe('ghu_new')
    expect(JSON.parse(w.local.map.get(SIGN_IN_SESSION_KEY)!)).toEqual({
      refreshToken: 'ghr_next',
      expiresAt: NOW + 8 * HOUR,
      refreshExpiresAt: NOW + 180 * 24 * HOUR,
      login: 'octocat',
    })
    expect(signIn.useSignIn.getState()).toEqual({ login: 'octocat', signedIn: true, working: false, message: null })
    expect(w.session.map.has(SIGN_IN_PENDING_KEY)).toBe(false)
  })

  it("refuses a code whose state this tab didn't send, without asking for a token", async () => {
    const { w } = await startedWorld({})
    w.deps.location.search = '?repo=a/b&code=abc&state=forged'
    await signIn.completeSignIn({ kind: 'code', code: 'abc', state: 'forged' })
    expect(w.fetch).not.toHaveBeenCalled()
    expect(w.urls).toEqual(['/?repo=a%2Fb'])
    expect(useAppStore.getState().token).toBe('')
    expect(signIn.useSignIn.getState().message).toMatch(/didn't start in this tab/)
  })

  it('refuses a trip that took too long', async () => {
    const { w, state } = await startedWorld({})
    w.clock.now += signIn.PENDING_MAX_AGE_MS + 1
    await signIn.completeSignIn({ kind: 'code', code: 'abc', state })
    expect(w.fetch).not.toHaveBeenCalled()
    expect(signIn.useSignIn.getState().message).not.toBeNull()
  })

  it('says nothing when the visitor cancelled on GitHub', async () => {
    const { w, state } = await startedWorld({})
    await signIn.completeSignIn({ kind: 'error', error: 'access_denied', state })
    expect(w.fetch).not.toHaveBeenCalled()
    expect(signIn.useSignIn.getState()).toMatchObject({ signedIn: false, working: false, message: null })
  })

  it('says so when the helper refuses or cannot be reached', async () => {
    const refused = await startedWorld({ [signIn.TOKEN_ROUTE]: () => json(400, { error: 'bad_verification_code' }) })
    await signIn.completeSignIn({ kind: 'code', code: 'abc', state: refused.state })
    expect(useAppStore.getState().token).toBe('')
    expect(signIn.useSignIn.getState().message).toMatch(/did not hand over a token/)

    const down = await startedWorld({ [signIn.TOKEN_ROUTE]: () => Promise.reject(new TypeError('offline')) })
    await signIn.completeSignIn({ kind: 'code', code: 'abc', state: down.state })
    expect(signIn.useSignIn.getState().message).toMatch(/Couldn't reach/)
  })
})

describe('sign in: keeping the token fresh', () => {
  function signedInWorld(expiresAt: number, routes: Record<string, () => Response | Promise<Response>> = {}) {
    const w = world('', routes)
    w.local.map.set(TOKEN_STORAGE_KEY, 'ghu_old')
    w.local.map.set(SIGN_IN_SESSION_KEY, JSON.stringify({ refreshToken: 'ghr_old', expiresAt, refreshExpiresAt: NOW + 100 * 24 * HOUR, login: 'octocat' }))
    useAppStore.setState({ token: 'ghu_old' })
    signIn.setSignInDeps(w.deps)
    return w
  }

  it('renews a token that is due, keeping the login', async () => {
    const w = signedInWorld(NOW + 5 * 60 * 1000, { [signIn.REFRESH_ROUTE]: () => json(200, TOKEN_ANSWER) })
    await signIn.refreshIfDue()
    const [, init] = w.fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(JSON.parse(init.body as string)).toEqual({ refresh_token: 'ghr_old' })
    expect(useAppStore.getState().token).toBe('ghu_new')
    expect(JSON.parse(w.local.map.get(SIGN_IN_SESSION_KEY)!)).toMatchObject({ refreshToken: 'ghr_next', login: 'octocat' })
  })

  it('leaves a token alone until it is due, and then renews it on a timer', async () => {
    const w = signedInWorld(NOW + 2 * HOUR, { [signIn.REFRESH_ROUTE]: () => json(200, TOKEN_ANSWER) })
    await signIn.refreshIfDue()
    expect(w.fetch).not.toHaveBeenCalled()
    w.clock.now = NOW + 2 * HOUR - signIn.REFRESH_MARGIN_MS
    await vi.advanceTimersByTimeAsync(2 * HOUR - signIn.REFRESH_MARGIN_MS)
    expect(w.fetch).toHaveBeenCalledTimes(1)
    expect(useAppStore.getState().token).toBe('ghu_new')
  })

  it("takes the token another tab renewed instead of spending the refresh token again", async () => {
    const w = signedInWorld(NOW + 2 * HOUR)
    w.local.map.set(TOKEN_STORAGE_KEY, 'ghu_from_other_tab')
    await signIn.refreshIfDue()
    expect(w.fetch).not.toHaveBeenCalled()
    expect(useAppStore.getState().token).toBe('ghu_from_other_tab')
  })

  it('signs out when GitHub refuses the refresh token', async () => {
    const w = signedInWorld(NOW - 1, { [signIn.REFRESH_ROUTE]: () => json(400, { error: 'bad_refresh_token' }) })
    await signIn.refreshIfDue()
    expect(useAppStore.getState().token).toBe('')
    expect(w.local.map.has(SIGN_IN_SESSION_KEY)).toBe(false)
    expect(signIn.useSignIn.getState()).toMatchObject({ signedIn: false, message: expect.stringMatching(/Sign in again/) })
  })

  it('signs out without asking when the refresh token itself has expired', async () => {
    const w = signedInWorld(NOW - 1)
    w.local.map.set(SIGN_IN_SESSION_KEY, JSON.stringify({ refreshToken: 'ghr_old', expiresAt: NOW - 1, refreshExpiresAt: NOW - 1, login: null }))
    await signIn.refreshIfDue()
    expect(w.fetch).not.toHaveBeenCalled()
    expect(useAppStore.getState().token).toBe('')
  })

  it('keeps the token and tries again later when the helper is down', async () => {
    let calls = 0
    const w = signedInWorld(NOW - 1, {
      [signIn.REFRESH_ROUTE]: () => (++calls === 1 ? Promise.reject(new TypeError('offline')) : json(200, TOKEN_ANSWER)),
    })
    await signIn.refreshIfDue()
    expect(useAppStore.getState().token).toBe('ghu_old')
    expect(signIn.useSignIn.getState().signedIn).toBe(true)
    await vi.advanceTimersByTimeAsync(signIn.RETRY_MS)
    expect(w.fetch).toHaveBeenCalledTimes(2)
    expect(useAppStore.getState().token).toBe('ghu_new')
  })

  it('renews an expired token before the app first renders', async () => {
    signedInWorld(NOW - HOUR, { [signIn.REFRESH_ROUTE]: () => json(200, TOKEN_ANSWER) })
    await signIn.initSignIn()
    expect(useAppStore.getState().token).toBe('ghu_new')
  })

  it('drops a session whose token is gone', async () => {
    const w = signedInWorld(NOW + 2 * HOUR)
    w.local.map.delete(TOKEN_STORAGE_KEY)
    await signIn.initSignIn()
    expect(w.local.map.has(SIGN_IN_SESSION_KEY)).toBe(false)
    expect(signIn.useSignIn.getState().signedIn).toBe(false)
  })

  it('forgets the sign-in when a token is pasted by hand, and signs out on request', () => {
    const w = signedInWorld(NOW + 2 * HOUR)
    signIn.forgetSignIn()
    expect(w.local.map.has(SIGN_IN_SESSION_KEY)).toBe(false)
    expect(useAppStore.getState().token).toBe('ghu_old')

    const v = signedInWorld(NOW + 2 * HOUR)
    signIn.signOut()
    expect(v.local.map.has(SIGN_IN_SESSION_KEY)).toBe(false)
    expect(useAppStore.getState().token).toBe('')
    expect(signIn.useSignIn.getState()).toMatchObject({ signedIn: false, message: null })
  })
})
