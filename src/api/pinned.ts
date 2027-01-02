/**
 * The repos a signed-in visitor pinned to their GitHub profile, for the start screen's suggestions.
 * One GraphQL request (REST has no pins); its points are a budget apart from the hourly requests.
 */

/** GitHub allows six pins. */
const PINNED_QUERY =
  'query { viewer { pinnedItems(first: 6, types: [REPOSITORY]) { nodes { ... on Repository { nameWithOwner isPrivate } } } } }'

/**
 * The 'owner/repo' names in GitHub's answer, in the order they are pinned. Private repos are left
 * out: a suggestion shows up unasked, perhaps on a shared screen.
 */
export function pinnedFrom(answer: unknown): string[] {
  const nodes = (answer as { data?: { viewer?: { pinnedItems?: { nodes?: unknown } } } } | null)?.data?.viewer?.pinnedItems?.nodes
  if (!Array.isArray(nodes)) return []
  return (nodes as Array<{ nameWithOwner?: unknown; isPrivate?: unknown } | null>).flatMap((node) =>
    node?.isPrivate === false && typeof node.nameWithOwner === 'string' && /^[\w.-]+\/[\w.-]+$/.test(node.nameWithOwner)
      ? [node.nameWithOwner]
      : [],
  )
}

/** Asks GitHub for the token's owner's pins. Throws when GitHub can't be reached or refuses. */
export async function fetchPinnedRepos(token: string, opts: { fetch?: typeof fetch; signal?: AbortSignal } = {}): Promise<string[]> {
  const response = await (opts.fetch ?? fetch)('https://api.github.com/graphql', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ query: PINNED_QUERY }),
    credentials: 'omit',
    signal: opts.signal,
  })
  if (!response.ok) throw new Error(`GitHub answered ${response.status}`)
  return pinnedFrom(await response.json())
}
