import { useEffect, useState, type RefObject } from 'react'
import { SIGN_IN_AVAILABLE, startSignIn, useSignIn } from '../auth/signIn'
import { recentRepos, sharedRepoStore, type RecentRepo } from '../api/repoCache'
import { useAppStore } from '../store/useAppStore'
import { useTheme } from '../theme/useTheme'
import type { Theme } from '../theme/themes'
import { useRateBudget } from '../hooks/useRateBudget'
import { SAMPLES, type Sample } from '../samples/samples'
import { formatClock, relativeTime } from './graphUtils'
import { GitHubIcon, LinkIcon, StarIcon } from './icons'

export interface EmptyStateProps {
  /** the address field: what is typed so far, shared with the bar's own field */
  value: string
  onChange: (value: string) => void
  onSubmit: () => void
  inputRef: RefObject<HTMLInputElement | null>
  /** a repo ('owner/repo') or a login was picked: fill the address field and load it */
  onPick: (example: string) => void
  /** a snapshot sample was picked: open it without a request */
  onSample: (sample: Sample) => void
  /** 'owner/repo' of a sample on its way in, if any */
  sampleLoading?: string | null
  /** opens the token panel */
  onAddToken?: () => void
}

/** The app's own source, linked from the start screen. */
const SOURCE_URL = 'https://github.com/SailmanSeeulater/gitube'

/** Who made gitube, and where to find them. */
const MAKER = 'Perfect Phanitchaleun'
const MAKER_LINKS: ReadonlyArray<{ label: string; href: string }> = [
  { label: 'Portfolio', href: 'https://latesailor.dev' },
  { label: 'LinkedIn', href: 'https://www.linkedin.com/in/perfect-phanitchaleun' },
  { label: 'GitHub', href: 'https://github.com/SailmanSeeulater' },
]

const PEOPLE: ReadonlyArray<{ value: string; note: string }> = [
  { value: 'torvalds', note: 'since 2011' },
  { value: 'karpathy', note: '15 years' },
]

/**
 * The fewest requests a person view can take without a token (3 to 9: README, "A person"). Below
 * it the people chips grey out until the budget refills.
 */
const PERSON_MIN_REQUESTS = 3

/** Recent chips shown at most. */
const MAX_RECENT = 4

const chip =
  'ui-press group flex h-9 max-w-full items-center gap-2 rounded-full border border-ui-border bg-ui-panel px-3.5 text-[13px] text-ui-text shadow-soft hover:border-ui-accent/60'
const chipNote = 'shrink-0 text-[11px] text-ui-muted group-hover:text-ui-text-dim'
const rowLabel = 'w-full text-[11px] font-medium uppercase tracking-[0.08em] text-ui-muted sm:w-[3.5rem] sm:shrink-0 sm:text-left'

/**
 * What gitube draws, in the active theme's colours: a trunk with three branches, one merging back.
 * The lines draw themselves in once (see ui-draw in index.css); the stations follow.
 */
function HeroMap({ theme }: { theme: Theme }) {
  const [a, b, c] = theme.branchColors
  const line = (delay: number) => ({ pathLength: 1, className: 'ui-draw', style: { animationDelay: `${delay}ms` } })
  const dot = (delay: number) => ({ className: 'ui-fade', style: { animationDelay: `${delay}ms` } })
  const interchange = (cx: number, delay: number) => (
    <circle cx={cx} cy="60" r="5.5" fill={theme.canvas} stroke={theme.stationRing} strokeWidth="2.5" {...dot(delay)} />
  )
  return (
    <svg viewBox="0 0 320 104" aria-hidden focusable="false" className="h-auto w-[min(260px,64vw)]">
      <g fill="none" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round">
        <path d="M18 60H302" stroke={theme.accent} {...line(0)} />
        <path d="M72 60l28-28h68l28 28" stroke={a} {...line(260)} />
        <path d="M132 60l24 24h78" stroke={b} {...line(420)} />
        <path d="M222 60l24-24h40" stroke={c} {...line(580)} />
      </g>
      {interchange(72, 500)}
      {interchange(132, 620)}
      {interchange(196, 700)}
      {interchange(222, 780)}
      <circle cx="234" cy="84" r="6" fill={b} {...dot(900)} />
      <circle cx="286" cy="36" r="6" fill={c} {...dot(1000)} />
      <circle cx="302" cy="60" r="7" fill={theme.accent} {...dot(820)} />
      <circle cx="18" cy="60" r="6" fill={theme.canvas} stroke={theme.stationRing} strokeWidth="2.5" {...dot(0)} />
    </svg>
  )
}

/**
 * How much of GitHub's hourly budget is left, so a click never lands on a rate limit unannounced:
 * "58 of 60 free requests left this hour", or, once spent, when it refills and what still works.
 */
function BudgetLine({
  budget,
  reset,
  onAddToken,
}: {
  budget: { remaining: number | null; limit: number | null }
  reset: string
  onAddToken?: () => void
}) {
  if (budget.remaining === null) return null
  const free = budget.limit === null || budget.limit <= 60
  const of = budget.limit !== null ? ` of ${budget.limit.toLocaleString('en-US')}` : ''
  if (budget.remaining < PERSON_MIN_REQUESTS) {
    return (
      <p role="status" className="text-pretty text-[12px] text-ui-warn">
        GitHub's free requests are used up{reset ? ` until ${reset}` : ' for this hour'}. The repo samples still open instantly
        {onAddToken ? (
          <>
            , or{' '}
            <button type="button" onClick={onAddToken} className="font-medium text-ui-accent hover:underline">
              {SIGN_IN_AVAILABLE ? 'sign in' : 'add a token'}
            </button>{' '}
            for 5,000 an hour.
          </>
        ) : (
          '.'
        )}
      </p>
    )
  }
  return (
    <p className="flex items-center justify-center gap-1.5 text-[12px] text-ui-muted">
      <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-ui-accent" />
      <span className="tabular-nums">
        {budget.remaining.toLocaleString('en-US')}
        {of} {free ? 'free requests' : 'requests'} left this hour
      </span>
      <span aria-hidden className="text-ui-border">
        ·
      </span>
      <span>samples use none</span>
    </p>
  )
}

/** The start screen's address field: the one thing to do here, and what to paste into it. */
function AddressForm({ value, onChange, onSubmit, inputRef }: Pick<EmptyStateProps, 'value' | 'onChange' | 'onSubmit' | 'inputRef'>) {
  return (
    <form
      role="search"
      onSubmit={(event) => {
        event.preventDefault()
        onSubmit()
      }}
      className="ui-rise flex w-full max-w-[600px] flex-col gap-2 [animation-delay:60ms]"
    >
      <label htmlFor="gitube-address" className="text-balance text-[14px] font-medium text-ui-text">
        Copy your repo&rsquo;s link from GitHub and paste it here
      </label>
      <div className="ui-field-frame flex h-12 items-center gap-2 rounded-2xl border border-ui-border bg-ui-panel pl-3.5 pr-1.5 shadow-soft">
        <LinkIcon size={16} className="shrink-0 text-ui-muted max-[400px]:hidden" />
        <input
          id="gitube-address"
          ref={inputRef}
          type="text"
          inputMode="url"
          enterKeyHint="go"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder="github.com/you/your-repo"
          aria-describedby="gitube-address-hint"
          aria-keyshortcuts="/"
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          className="h-full min-w-0 flex-1 bg-transparent text-[15px] text-ui-text outline-none placeholder:text-ui-muted"
        />
        <button
          type="submit"
          className="ui-press h-9 shrink-0 rounded-xl bg-ui-accent px-4 text-[14px] font-semibold text-ui-accent-text hover:opacity-90"
        >
          Draw map
        </button>
      </div>
      <p id="gitube-address-hint" className="text-[13px] text-ui-muted">
        You can also type <span className="font-mono text-[12px] text-ui-text-dim">owner/repo</span> or a GitHub username.
      </p>
    </form>
  )
}

/**
 * Why signing in is worth it, and the button. Gone once there is a token (signed in or pasted), when
 * a line says who is signed in instead. It recommends and never blocks: the field above works without.
 */
function SignInCard() {
  const token = useAppStore((s) => s.token)
  const { signedIn, login, working } = useSignIn()
  if (!SIGN_IN_AVAILABLE) return null
  if (signedIn) {
    return (
      <p className="flex items-center gap-1.5 text-[13px] text-ui-text-dim">
        <GitHubIcon size={14} className="text-ui-text" />
        <span>Signed in{login ? ` as @${login}` : ' with GitHub'}</span>
      </p>
    )
  }
  if (token) return null
  return (
    <section
      aria-labelledby="gitube-sign-in"
      className="ui-rise flex w-full max-w-[600px] flex-col gap-3 rounded-2xl border border-ui-accent/40 bg-ui-panel p-4 text-left shadow-soft [animation-delay:90ms] sm:flex-row sm:items-center sm:gap-5"
    >
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <h2 id="gitube-sign-in" className="text-[15px] font-semibold text-ui-text">
          Better when you sign in
        </h2>
        <p className="text-pretty text-[13px] leading-relaxed text-ui-text-dim">
          GitHub then allows 5,000 requests an hour instead of 60, enough for bigger repos. Access is read-only, and private repos
          are included only if you pick them.
        </p>
      </div>
      <div className="flex shrink-0 flex-col items-center gap-1.5">
        <button
          type="button"
          onClick={() => void startSignIn()}
          disabled={working}
          className="ui-press flex h-10 w-full items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-ui-text px-4 text-[14px] font-medium text-ui-bg hover:opacity-90 disabled:opacity-60"
        >
          <GitHubIcon size={16} />
          {working ? 'Signing in…' : 'Sign in with GitHub'}
        </button>
        <span className="text-[12px] text-ui-muted">Optional</span>
      </div>
    </section>
  )
}

/**
 * The start screen, shown until something is loaded: what gitube is, in a line, and one click into
 * either mode (an example repo, an example person, or a repo opened here before).
 */
export default function EmptyState({ value, onChange, onSubmit, inputRef, onPick, onSample, sampleLoading = null, onAddToken }: EmptyStateProps) {
  const theme = useTheme()
  const budget = useRateBudget()
  const reset = formatClock(budget.resetAt)
  const spent = budget.remaining !== null && budget.remaining < PERSON_MIN_REQUESTS
  // repos loaded in this browser before; loading one again within a day costs no requests
  const [recent, setRecent] = useState<RecentRepo[]>([])
  useEffect(() => {
    const store = sharedRepoStore()
    if (!store) return
    let live = true
    void recentRepos(store, Date.now()).then((list) => {
      if (live) setRecent(list.slice(0, MAX_RECENT))
    })
    return () => {
      live = false
    }
  }, [])

  return (
    // The whole width scrolls. (It once let the pointer through beside the column, so the wheel did
    // nothing there and the page seemed to freeze. Dropped files are caught on the window.)
    <main className="ui-scroll absolute inset-0 z-10 overflow-y-auto">
      <div className="mx-auto flex min-h-full w-full max-w-[640px] flex-col items-center justify-center gap-7 px-5 pb-8 pt-20 text-center">
        <HeroMap theme={theme} />

        <div className="ui-rise flex flex-col items-center gap-3">
          <h1 className="text-balance text-[32px] font-semibold leading-[1.08] tracking-[-0.03em] text-ui-text sm:text-[44px]">
            A tube map of any GitHub repo.
          </h1>
          <p className="max-w-[30rem] text-pretty text-[15px] leading-relaxed text-ui-text-dim">
            Every branch gets its own line, forking off and merging back. Enter a username instead and their repos become lines
            through the years.
          </p>
        </div>

        <AddressForm value={value} onChange={onChange} onSubmit={onSubmit} inputRef={inputRef} />

        <SignInCard />

        <div className="ui-rise flex w-full max-w-[600px] flex-col gap-3 [animation-delay:120ms]">
          <BudgetLine budget={budget} reset={reset} onAddToken={onAddToken} />
          <div className="flex flex-wrap items-center justify-center gap-2 sm:flex-nowrap sm:justify-start">
            <span className={rowLabel} title="snapshots served with gitube: they open instantly and use no GitHub requests">
              Repos
            </span>
            {SAMPLES.map((sample) => {
              const name = `${sample.owner}/${sample.repo}`
              return (
                <button
                  key={name}
                  type="button"
                  onClick={() => onSample(sample)}
                  disabled={sampleLoading !== null}
                  title="a snapshot: opens instantly, no GitHub requests"
                  className={`${chip} disabled:opacity-60`}
                >
                  <span className="truncate font-mono text-[12px]">{name}</span>
                  <span className={chipNote}>{sampleLoading === name ? 'opening…' : sample.note}</span>
                </button>
              )
            })}
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2 sm:flex-nowrap sm:justify-start">
            <span className={rowLabel}>People</span>
            {PEOPLE.map((example) => (
              <button
                key={example.value}
                type="button"
                onClick={() => onPick(example.value)}
                disabled={spent}
                title={spent ? `needs 3 to 9 GitHub requests; the free ones refill${reset ? ` at ${reset}` : ' within the hour'}` : 'loads live: 3 to 9 GitHub requests'}
                className={`${chip} disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:border-ui-border`}
              >
                <span className="truncate font-mono text-[12px]">{example.value}</span>
                <span className={chipNote}>{spent && reset ? `after ${reset}` : example.note}</span>
              </button>
            ))}
          </div>
          {recent.length > 0 && (
            <div className="flex flex-wrap items-center justify-center gap-2 sm:justify-start">
              <span className={rowLabel} title="opened in this browser before; within a day they load without a request">
                Recent
              </span>
              {recent.map((r) => (
                <button key={`${r.owner}/${r.repo}`} type="button" onClick={() => onPick(`${r.owner}/${r.repo}`)} className={chip}>
                  <span className="truncate font-mono text-[12px]">
                    {r.owner}/{r.repo}
                  </span>
                  <span className={chipNote}>{relativeTime(r.savedAt)}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        <footer className="ui-rise flex w-full max-w-[420px] flex-col items-center gap-3 border-t border-ui-border pt-5 text-[12px] text-ui-muted [animation-delay:260ms]">
          <p className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1">
            <span>
              Made by <span className="font-medium text-ui-text-dim">{MAKER}</span>
            </span>
            {MAKER_LINKS.map((link) => (
              <span key={link.label} className="inline-flex items-center gap-2">
                <span aria-hidden className="text-ui-border">
                  ·
                </span>
                <a href={link.href} target="_blank" rel="noreferrer" className="text-ui-accent hover:underline">
                  {link.label}
                </a>
              </span>
            ))}
          </p>
          <nav aria-label="About gitube" className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1">
            <a href="/about/" className="text-ui-accent hover:underline">
              How it works
            </a>
            <a href="/privacy/" className="text-ui-accent hover:underline">
              Privacy policy
            </a>
            <a href={SOURCE_URL} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-ui-accent hover:underline">
              <StarIcon size={12} />
              Star it on GitHub
            </a>
          </nav>
        </footer>
      </div>
    </main>
  )
}
