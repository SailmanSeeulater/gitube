/**
 * "Sign in with GitHub": a token without visiting GitHub's token settings.
 *
 * The visitor goes to GitHub, approves gitube (a GitHub App asking for read-only access), and comes
 * back to the same address with a one-time code. The page posts the code to gitube's sign-in
 * helper (server/auth/gitube-auth.mjs, on the same origin at /auth/), which holds the app's
 * client secret and swaps the code for a token. From there the token is used exactly like a pasted
 * one: it lives in the store and in localStorage, and API requests take it to api.github.com alone.
 * The helper sees tokens only in passing, when one is issued or renewed, and stores none.
 *
 * - PKCE and a random state guard the trip: the verifier and state stay in this tab's
 *   sessionStorage, so a code that did not start here is refused.
 * - The code comes back in the address bar; it is taken out (replaceState) before the app first
 *   renders, and the visitor lands on the address they left from.
 * - A GitHub App's token expires after 8 hours. The session keeps its refresh token, and a new
 *   token is fetched 10 minutes before the old one runs out, or straight away when the page
 *   opens on an expired one. Tabs take turns (Web Locks) so two never spend the same refresh
 *   token, and a tab adopts a token another tab fetched.
 * - Pasting a token or clearing it ends the session; so does a refresh GitHub refuses.
 *
 * Hidden unless VITE_GITHUB_CLIENT_ID is set (.env.production), so a fork or a local build without
 * the helper never offers a button that cannot work.
 */
import { create } from 'zustand'
import { track } from '../analytics/umami'
import { SIGN_IN_PENDING_KEY, SIGN_IN_SESSION_KEY, TOKEN_STORAGE_KEY } from '../storageKeys'
import { useAppStore } from '../store/useAppStore'

export const AUTHORIZE_URL = 'https://github.com/login/oauth/authorize'
/** The helper's routes, on this origin (nginx passes /auth/ to it). */
export const TOKEN_ROUTE = '/auth/token'
export const REFRESH_ROUTE = '/auth/refresh'
/** A token is refreshed this long before it expires. */
export const REFRESH_MARGIN_MS = 10 * 60 * 1000
/** After a refresh that failed for want of a network, try again this much later. */
export const RETRY_MS = 60 * 1000
/** How long the first render waits for a sign-in or refresh to finish before going on without it. */
export const STARTUP_WAIT_MS = 6000
/** A trip to GitHub older than this is stale: its code is long expired anyway (GitHub's last 10 minutes). */
export const PENDING_MAX_AGE_MS = 15 * 60 * 1000
/** The query parameters GitHub adds on the way back. */
const CALLBACK_PARAMS = ['code', 'state', 'error', 'error_description', 'error_uri', 'setup_action', 'installation_id']

export interface SignInEnv {
  VITE_GITHUB_CLIENT_ID?: string
  /** the app's slug (github.com/apps/<slug>), for the "give access to private repos" link */
  VITE_GITHUB_APP_SLUG?: string
}

export interface SignInConfig {
  clientId: string
  appSlug: string
}

export function signInConfig(env: SignInEnv = import.meta.env as SignInEnv): SignInConfig {
  const clientId = env.VITE_GITHUB_CLIENT_ID?.trim() ?? ''
  const appSlug = env.VITE_GITHUB_APP_SLUG?.trim() ?? ''
  return {
    clientId: /^[A-Za-z0-9.]{1,64}$/.test(clientId) ? clientId : '',
    appSlug: /^[a-z0-9-]{1,64}$/.test(appSlug) ? appSlug : '',
  }
}

const CONFIG = signInConfig()

/** Whether this build offers "Sign in with GitHub". */
export const SIGN_IN_AVAILABLE = CONFIG.clientId !== ''

/** What the nudges that open the token panel say: signing in is the easier way, where it is offered. */
export const TOKEN_ACTION = SIGN_IN_AVAILABLE ? 'sign in with GitHub' : 'add a token'

/** Where a signed-in visitor gives the app access to private repos, or null without a slug. */
export const INSTALL_URL = CONFIG.appSlug ? `https://github.com/apps/${CONFIG.appSlug}/installations/new` : null

/** The sign-in, as kept in localStorage under SIGN_IN_SESSION_KEY. Times are epoch milliseconds. */
export interface Session {
  refreshToken: string | null
  expiresAt: number | null
  refreshExpiresAt: number | null
  login: string | null
}

/** The trip to GitHub, as kept in sessionStorage under SIGN_IN_PENDING_KEY. */
interface Pending {
  state: string
  verifier: string
  returnTo: string
  startedAt: number
}

/** What the UI shows: who is signed in, whether a sign-in is under way, and a note if one failed. */
export interface SignInUi {
  login: string | null
  signedIn: boolean
  working: boolean
  message: string | null
}

/** Everything the module touches outside itself, so tests can stand in for the browser. */
export interface SignInDeps {
  fetch: typeof fetch
  local: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null
  session: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null
  location: { origin: string; pathname: string; search: string; hash: string; assign: (url: string) => void }
  replaceUrl: (url: string) => void
  now: () => number
  random: (bytes: number) => Uint8Array
  sha256: (text: string) => Promise<Uint8Array>
  /** runs fn while no other tab of this site runs it (Web Locks); just runs it where there are none */
  exclusive: <T>(fn: () => Promise<T>) => Promise<T>
}

function storageOrNull(kind: 'localStorage' | 'sessionStorage'): Storage | null {
  try {
    return typeof window !== 'undefined' ? window[kind] : null
  } catch {
    return null
  }
}

function defaultDeps(): SignInDeps {
  return {
    fetch: (...args) => fetch(...args),
    local: storageOrNull('localStorage'),
    session: storageOrNull('sessionStorage'),
    location: typeof window !== 'undefined' ? window.location : { origin: '', pathname: '/', search: '', hash: '', assign: () => {} },
    replaceUrl: (url) => window.history.replaceState(window.history.state, '', url),
    now: () => Date.now(),
    random: (bytes) => crypto.getRandomValues(new Uint8Array(bytes)),
    sha256: async (text) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))),
    exclusive: (fn) =>
      typeof navigator !== 'undefined' && navigator.locks ? navigator.locks.request('gitube:sign-in-refresh', fn) : fn(),
  }
}

let deps: SignInDeps | null = null
const env = () => (deps ??= defaultDeps())

/** Tests only: replace the browser, and reset the module's timers and UI state. */
export function setSignInDeps(next: SignInDeps | null): void {
  deps = next
  if (refreshTimer !== null) clearTimeout(refreshTimer)
  refreshTimer = null
  const session = readSession()
  useSignIn.setState({ login: session?.login ?? null, signedIn: session !== null, working: false, message: null })
}

// ---------------------------------------------------------------- pure helpers

export function base64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** GitHub's authorize address for this trip. */
export function authorizeUrl(params: { clientId: string; redirectUri: string; state: string; challenge: string }): string {
  const query = new URLSearchParams({
    client_id: params.clientId,
    redirect_uri: params.redirectUri,
    state: params.state,
    code_challenge: params.challenge,
    code_challenge_method: 'S256',
    allow_signup: 'true',
  })
  return `${AUTHORIZE_URL}?${query.toString()}`
}

export type Callback = { kind: 'code'; code: string; state: string } | { kind: 'error'; error: string; state: string }

/** GitHub's answer in a location.search string, or null when there is none. */
export function readCallback(search: string): Callback | null {
  const params = new URLSearchParams(search)
  const state = params.get('state')
  if (state === null) return null
  const code = params.get('code')
  if (code !== null) return { kind: 'code', code, state }
  const error = params.get('error')
  if (error !== null) return { kind: 'error', error, state }
  return null
}

/** A location.search string without GitHub's parameters. */
export function withoutCallback(search: string): string {
  const params = new URLSearchParams(search)
  for (const name of CALLBACK_PARAMS) params.delete(name)
  const rest = params.toString()
  return rest ? `?${rest}` : ''
}

/** The session a token answer starts, or null when the answer holds no token. */
export function sessionFrom(answer: unknown, now: number, login: string | null): { token: string; session: Session } | null {
  if (answer === null || typeof answer !== 'object') return null
  const a = answer as Record<string, unknown>
  if (typeof a.access_token !== 'string' || a.access_token === '') return null
  const seconds = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? now + value * 1000 : null)
  return {
    token: a.access_token,
    session: {
      refreshToken: typeof a.refresh_token === 'string' && a.refresh_token !== '' ? a.refresh_token : null,
      expiresAt: seconds(a.expires_in),
      refreshExpiresAt: seconds(a.refresh_token_expires_in),
      login,
    },
  }
}

/** Whether a session's token is due for a refresh at `now`. */
export function refreshDue(session: Session, now: number): boolean {
  return session.refreshToken !== null && session.expiresAt !== null && session.expiresAt - REFRESH_MARGIN_MS <= now
}

// ---------------------------------------------------------------- state

function parseSession(raw: string | null): Session | null {
  if (raw === null) return null
  try {
    const s = JSON.parse(raw) as Partial<Session>
    if (s === null || typeof s !== 'object') return null
    const time = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : null)
    return {
      refreshToken: typeof s.refreshToken === 'string' && s.refreshToken !== '' ? s.refreshToken : null,
      expiresAt: time(s.expiresAt),
      refreshExpiresAt: time(s.refreshExpiresAt),
      login: typeof s.login === 'string' && /^[A-Za-z0-9-]{1,39}$/.test(s.login) ? s.login : null,
    }
  } catch {
    return null
  }
}

function safely<T>(fn: () => T, fallback: T): T {
  try {
    return fn()
  } catch {
    return fallback
  }
}

export function readSession(): Session | null {
  const local = env().local
  return local ? parseSession(safely(() => local.getItem(SIGN_IN_SESSION_KEY), null)) : null
}

function writeSession(session: Session | null): void {
  const local = env().local
  if (!local) return
  safely(() => (session ? local.setItem(SIGN_IN_SESSION_KEY, JSON.stringify(session)) : local.removeItem(SIGN_IN_SESSION_KEY)), undefined)
}

export const useSignIn = create<SignInUi>(() => ({ login: null, signedIn: false, working: false, message: null }))

function showSession(session: Session | null, message: string | null = null): void {
  useSignIn.setState({ login: session?.login ?? null, signedIn: session !== null, working: false, message })
}

/** Puts a token answer to use: the store gets the token, localStorage the session. */
function adopt(answer: unknown, login: string | null): boolean {
  const started = sessionFrom(answer, env().now(), login)
  if (!started) return false
  writeSession(started.session)
  useAppStore.getState().setToken(started.token)
  showSession(started.session)
  return true
}

/** Ends the sign-in on this side and says why, if anything needs saying. The token goes too. */
function end(message: string | null): void {
  writeSession(null)
  useAppStore.getState().setToken('')
  if (refreshTimer !== null) clearTimeout(refreshTimer)
  refreshTimer = null
  showSession(null, message)
}

async function postJson(route: string, body: Record<string, string>): Promise<{ ok: boolean; status: number; data: unknown }> {
  const response = await env().fetch(route, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    credentials: 'omit',
    cache: 'no-store',
  })
  let data: unknown = null
  try {
    data = await response.json()
  } catch {
    // not JSON: an nginx error page, say
  }
  return { ok: response.ok, status: response.status, data }
}

/** The login a token belongs to (one request of its 5,000), or null if GitHub would not say. */
async function loginOf(token: string): Promise<string | null> {
  try {
    const response = await env().fetch('https://api.github.com/user', {
      headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}` },
      credentials: 'omit',
    })
    if (!response.ok) return null
    const user = (await response.json()) as { login?: unknown }
    return typeof user.login === 'string' && /^[A-Za-z0-9-]{1,39}$/.test(user.login) ? user.login : null
  } catch {
    return null
  }
}

// ---------------------------------------------------------------- the trip

/** Sends the visitor to GitHub to sign in; they come back to the address they are on now. */
export async function startSignIn(): Promise<void> {
  const { clientId } = CONFIG
  if (!clientId) return
  const d = env()
  const state = base64Url(d.random(32))
  const verifier = base64Url(d.random(32))
  const challenge = base64Url(await d.sha256(verifier))
  const returnTo = `${d.location.pathname}${withoutCallback(d.location.search)}${d.location.hash}`
  const pending: Pending = { state, verifier, returnTo, startedAt: d.now() }
  if (!d.session || safely(() => (d.session!.setItem(SIGN_IN_PENDING_KEY, JSON.stringify(pending)), false), true)) {
    showSession(readSession(), "This browser won't let gitube keep the sign-in's details for the trip to GitHub. Paste a token instead.")
    return
  }
  useSignIn.setState({ working: true, message: null })
  track('sign-in')
  d.location.assign(authorizeUrl({ clientId, redirectUri: `${d.location.origin}/`, state, challenge }))
}

function takePending(): Pending | null {
  const store = env().session
  if (!store) return null
  const raw = safely(() => store.getItem(SIGN_IN_PENDING_KEY), null)
  safely(() => store.removeItem(SIGN_IN_PENDING_KEY), undefined)
  if (raw === null) return null
  try {
    const p = JSON.parse(raw) as Partial<Pending>
    if (typeof p.state !== 'string' || typeof p.verifier !== 'string' || typeof p.startedAt !== 'number') return null
    const returnTo = typeof p.returnTo === 'string' && p.returnTo.startsWith('/') && !p.returnTo.startsWith('//') ? p.returnTo : '/'
    return { state: p.state, verifier: p.verifier, returnTo, startedAt: p.startedAt }
  } catch {
    return null
  }
}

/**
 * Finishes a sign-in when the address holds GitHub's answer: takes the answer out of the address,
 * checks it belongs to the trip this tab started, and swaps the code for a token. Resolves when
 * done, whatever the outcome (a failure leaves a message for the token panel).
 */
export async function completeSignIn(callback: Callback): Promise<void> {
  const d = env()
  const pending = takePending()
  const ours = pending !== null && pending.state === callback.state && d.now() - pending.startedAt <= PENDING_MAX_AGE_MS
  // the code leaves the address bar first, whatever happens next
  d.replaceUrl(ours ? pending.returnTo : `${d.location.pathname}${withoutCallback(d.location.search)}${d.location.hash}`)
  if (!ours) {
    showSession(readSession(), "That sign-in didn't start in this tab, or took too long. Try again.")
    return
  }
  if (callback.kind === 'error') {
    showSession(readSession(), callback.error === 'access_denied' ? null : 'GitHub did not sign you in. Try again.')
    return
  }
  useSignIn.setState({ working: true, message: null })
  try {
    const answer = await postJson(TOKEN_ROUTE, { code: callback.code, code_verifier: pending.verifier })
    const token = answer.ok && answer.data && typeof answer.data === 'object' ? (answer.data as { access_token?: unknown }).access_token : null
    if (typeof token !== 'string' || !adopt(answer.data, null)) {
      showSession(readSession(), 'GitHub did not hand over a token. Try signing in again.')
      return
    }
    const login = await loginOf(token)
    const session = readSession()
    if (session && login) {
      writeSession({ ...session, login })
      showSession({ ...session, login })
    }
    scheduleRefresh()
  } catch {
    showSession(readSession(), "Couldn't reach gitube's sign-in helper. Try again in a moment.")
  }
}

// ---------------------------------------------------------------- refresh

let refreshTimer: ReturnType<typeof setTimeout> | null = null

/** Fetches a new token if the session's is due, unless another tab already did. */
export async function refreshIfDue(): Promise<void> {
  const d = env()
  await d.exclusive(async () => {
    const session = readSession()
    if (!session) return
    if (!refreshDue(session, d.now())) {
      // another tab may have refreshed while this one waited: take its token
      const stored = d.local ? safely(() => d.local!.getItem(TOKEN_STORAGE_KEY), null) : null
      if (stored && stored !== useAppStore.getState().token) useAppStore.getState().setToken(stored)
      showSession(session)
      return
    }
    if (session.refreshExpiresAt !== null && session.refreshExpiresAt <= d.now()) {
      end('Your GitHub sign-in has expired. Sign in again.')
      return
    }
    let answer
    try {
      answer = await postJson(REFRESH_ROUTE, { refresh_token: session.refreshToken! })
    } catch {
      retryLater()
      return
    }
    if (answer.ok && adopt(answer.data, session.login)) return
    // GitHub refused the refresh token (revoked, or spent): signing in again is the only way back.
    // Anything else (the helper down, GitHub slow) is worth another try.
    if (answer.status === 400) end('Your GitHub sign-in has ended. Sign in again.')
    else retryLater()
  })
  scheduleRefresh()
}

function retryLater(): void {
  if (refreshTimer !== null) clearTimeout(refreshTimer)
  refreshTimer = setTimeout(() => void refreshIfDue(), RETRY_MS)
}

/** Sets the timer for the next refresh, or refreshes now if it is due. */
export function scheduleRefresh(): void {
  const session = readSession()
  if (refreshTimer !== null) clearTimeout(refreshTimer)
  refreshTimer = null
  if (!session || session.refreshToken === null || session.expiresAt === null) return
  const delay = session.expiresAt - REFRESH_MARGIN_MS - env().now()
  if (delay <= 0) {
    void refreshIfDue()
    return
  }
  // setTimeout holds at most 2^31 - 1 ms (24.8 days); a token lasts 8 hours, so this only guards
  refreshTimer = setTimeout(() => void refreshIfDue(), Math.min(delay, 2 ** 31 - 1))
}

// ---------------------------------------------------------------- the rest of the app

/** Signs out: the session and the token go. The token is not revoked; it lapses within 8 hours. */
export function signOut(): void {
  end(null)
}

/** A token was pasted or cleared by hand: the sign-in, if any, is over (the token itself is the caller's). */
export function forgetSignIn(): void {
  writeSession(null)
  if (refreshTimer !== null) clearTimeout(refreshTimer)
  refreshTimer = null
  showSession(null)
}

/** Drops the note a failed sign-in left. */
export function dismissSignInMessage(): void {
  useSignIn.setState({ message: null })
}

/**
 * Runs once before the first render (main.tsx): finishes a sign-in GitHub has just sent the
 * visitor back from, or refreshes a token that expired while the page was closed, so the app
 * starts with a working token. Waits STARTUP_WAIT_MS at most. Then keeps the token fresh.
 */
export async function initSignIn(): Promise<void> {
  const d = env()
  let session = readSession()
  // a session without its token (cleared in an older version, or by hand) is no session
  const token = d.local ? safely(() => d.local!.getItem(TOKEN_STORAGE_KEY), null) : null
  if (session && !token) {
    writeSession(null)
    session = null
  }
  showSession(session)
  const callback = readCallback(d.location.search)
  const work = callback ? completeSignIn(callback) : session && refreshDue(session, d.now()) ? refreshIfDue() : null
  if (work) await Promise.race([work, new Promise((resolve) => setTimeout(resolve, STARTUP_WAIT_MS))])
  scheduleRefresh()
  if (typeof window === 'undefined') return
  // back from sleep or a background tab, whose timers may have slept too
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') scheduleRefresh()
  })
  // another tab signed in, refreshed or signed out: follow it
  window.addEventListener('storage', (event) => {
    if (event.key !== null && event.key !== SIGN_IN_SESSION_KEY && event.key !== TOKEN_STORAGE_KEY) return
    const next = readSession()
    const stored = safely(() => d.local?.getItem(TOKEN_STORAGE_KEY) ?? '', '')
    if (next && stored !== useAppStore.getState().token) useAppStore.getState().setToken(stored)
    if (!next && useSignIn.getState().signedIn) useAppStore.getState().setToken(stored)
    showSession(next, useSignIn.getState().message)
    scheduleRefresh()
  })
}
