import { useQuery } from '@tanstack/react-query'
import { fetchPinnedRepos } from '../api/pinned'
import { useSignIn } from '../auth/signIn'
import { useAppStore } from '../store/useAppStore'

const NONE: readonly string[] = []

/**
 * The signed-in visitor's pinned repos ('owner/repo'); empty while loading, signed out, or if GitHub
 * won't say: they are suggestions, so a failure is not worth a message. The key holds the login,
 * never the token.
 */
export function usePinnedRepos(): readonly string[] {
  const token = useAppStore((s) => s.token)
  const { signedIn, login } = useSignIn()
  const enabled = signedIn && token !== ''
  const { data } = useQuery({
    queryKey: ['pinned', login],
    queryFn: ({ signal }) => fetchPinnedRepos(token, { signal }),
    enabled,
  })
  return enabled && data ? data : NONE
}
