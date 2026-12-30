import type { Sample } from '../samples/samples'
import type { GitHubFetchError } from '../types'
import { SIGN_IN_AVAILABLE, TOKEN_ACTION } from '../auth/signIn'
import { formatClock } from './graphUtils'
import { AlertIcon, CloseIcon } from './icons'

/**
 * A fetch failure, bad_file (a saved repo file that could not be opened), export_failed (the image
 * could not be made; for these two, message says why) or chunk_failed (a part of the app that loads
 * on demand could not be fetched, even on its retry: the connection dropped, or the tab is older
 * than the earlier builds the server keeps. A reload fetches it afresh; see lazy/chunk.ts).
 */
export type ErrorCode = GitHubFetchError['code'] | 'bad_file' | 'export_failed' | 'chunk_failed'

export interface ErrorCardProps {
  code: ErrorCode
  message?: string
  resetAt?: string | null
  onAddToken?: () => void
  /** chunk_failed's action */
  onReload?: () => void
  onDismiss?: () => void
  /** shown in place of the code's own title (person mode words some codes for a user) */
  title?: string
  /** shown in place of the code's own hint */
  hint?: string
  /** snapshot samples to open meanwhile (they cost no requests): offered on a rate limit */
  samples?: ReadonlyArray<Sample>
  onSample?: (sample: Sample) => void
}

interface Copy {
  title: string
  hint: string
  tokenAction?: string
  reloadAction?: string
}

function copyFor(code: ErrorCode, resetAt: string | null | undefined, message: string | undefined): Copy {
  const reset = formatClock(resetAt)
  switch (code) {
    case 'invalid_url':
      return {
        title: "that doesn't look like a GitHub repo or user",
        hint: 'try owner/repo, a login, or a github.com link.',
      }
    case 'not_found':
      return {
        title: 'repo not found',
        hint: SIGN_IN_AVAILABLE
          ? 'check the spelling. private repos only appear once you sign in and give gitube access to them, or with a token that can read them.'
          : 'check the spelling. private repos only appear with a token that can read them.',
        tokenAction: TOKEN_ACTION,
      }
    case 'not_a_user':
      // No token action: a token cannot turn an organization into a user.
      return {
        title: "that's an organization",
        hint: 'person mode shows users: try one of its repos as owner/repo.',
      }
    case 'rate_limited':
      return {
        title: 'GitHub rate limit reached',
        hint: `${reset ? `resets at ${reset}. ` : ''}anonymous access allows 60 requests an hour; ${SIGN_IN_AVAILABLE ? 'signing in with GitHub' : 'a personal access token'} allows 5000.`,
        tokenAction: TOKEN_ACTION,
      }
    case 'unauthorized':
      return {
        title: 'GitHub rejected the token',
        hint: 'it may be expired or missing read access to this repo. edit or clear it and try again.',
        tokenAction: 'edit token',
      }
    case 'network':
      return {
        title: "couldn't reach GitHub",
        hint: 'check your connection and press Go again.',
      }
    case 'aborted':
      return {
        title: 'fetch cancelled',
        hint: 'press Go to start again.',
      }
    case 'empty_repo':
      return {
        title: 'this repository has no commits',
        hint: 'push a first commit and press Go again.',
      }
    case 'unknown':
      return {
        title: 'something went wrong',
        hint: message ? `${message} press Go to try again.` : 'press Go to try again.',
      }
    case 'bad_file':
      return {
        title: "couldn't open that file",
        hint: message ?? 'pick a .json file saved from gitube.',
      }
    case 'export_failed':
      return {
        title: "couldn't save the image",
        hint: message ? `${message}. try again, or save the data as JSON instead.` : 'try again, or save the data as JSON instead.',
      }
    case 'chunk_failed':
      return {
        title: "couldn't load that part of gitube",
        hint: 'the connection may have dropped, or the site was updated since this tab was opened. reload the page to fetch it again.',
        reloadAction: 'reload',
      }
  }
}

export default function ErrorCard({
  code,
  message,
  resetAt,
  onAddToken,
  onReload,
  onDismiss,
  title,
  hint,
  samples,
  onSample,
}: ErrorCardProps) {
  const copy = copyFor(code, resetAt, message)
  return (
    <div
      role="alert"
      className="absolute left-1/2 top-1/2 z-20 w-[340px] max-w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-ui-border ui-glass ui-pop p-4 text-[13px] shadow-soft"
    >
      <div className="flex items-start gap-3">
        <span className="mt-0.5 shrink-0 text-ui-warn">
          <AlertIcon size={16} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-medium text-ui-text">{title ?? copy.title}</p>
          <p className="mt-1 leading-snug text-ui-muted">{hint ?? copy.hint}</p>
          {copy.tokenAction && onAddToken && (
            <button
              type="button"
              onClick={onAddToken}
              className="ui-press mt-3 rounded-lg bg-ui-accent px-3 py-1.5 text-[12px] font-semibold text-ui-accent-text hover:opacity-90"
            >
              {copy.tokenAction}
            </button>
          )}
          {copy.reloadAction && onReload && (
            <button
              type="button"
              onClick={onReload}
              className="ui-press mt-3 rounded-lg bg-ui-accent px-3 py-1.5 text-[12px] font-semibold text-ui-accent-text hover:opacity-90"
            >
              {copy.reloadAction}
            </button>
          )}
          {samples && samples.length > 0 && onSample && (
            <div className="mt-3 border-t border-ui-border pt-3">
              <p className="text-[12px] text-ui-muted">meanwhile, open a sample (no requests):</p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {samples.map((sample) => (
                  <button
                    key={`${sample.owner}/${sample.repo}`}
                    type="button"
                    onClick={() => onSample(sample)}
                    className="ui-press rounded-full border border-ui-border bg-ui-panel px-2.5 py-1 font-mono text-[11px] text-ui-text hover:border-ui-accent/60"
                  >
                    {sample.owner}/{sample.repo}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss"
            className="ui-hit ui-press shrink-0 rounded-md p-1 text-ui-muted hover:bg-ui-hover hover:text-ui-text"
          >
            <CloseIcon />
          </button>
        )}
      </div>
    </div>
  )
}
