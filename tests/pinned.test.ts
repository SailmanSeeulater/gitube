import { describe, expect, it, vi } from 'vitest'
import { fetchPinnedRepos, pinnedFrom } from '../src/api/pinned'

const answer = (nodes: unknown) => ({ data: { viewer: { pinnedItems: { nodes } } } })

describe('pinned repos', () => {
  it('keeps the order they are pinned in, other people’s repos included', () => {
    expect(
      pinnedFrom(
        answer([
          { nameWithOwner: 'ada/engine', isPrivate: false },
          { nameWithOwner: 'babbage/difference.js', isPrivate: false },
        ]),
      ),
    ).toEqual(['ada/engine', 'babbage/difference.js'])
  })

  it('leaves out private repos, and any GitHub does not call public', () => {
    expect(pinnedFrom(answer([{ nameWithOwner: 'ada/secret', isPrivate: true }, { nameWithOwner: 'ada/unknown' }]))).toEqual([])
  })

  it('makes nothing of an answer without pins', () => {
    for (const odd of [null, {}, { data: null }, { data: { viewer: null } }, answer(null), answer([null, {}])]) {
      expect(pinnedFrom(odd)).toEqual([])
    }
  })

  it('sends the token to GitHub alone, in a header and not the address or body', async () => {
    const fake = vi.fn<typeof fetch>(async () => new Response(JSON.stringify(answer([{ nameWithOwner: 'ada/engine', isPrivate: false }]))))
    expect(await fetchPinnedRepos('tok-123', { fetch: fake })).toEqual(['ada/engine'])
    expect(fake).toHaveBeenCalledTimes(1)
    const [url, init] = fake.mock.calls[0]
    expect(url).toBe('https://api.github.com/graphql')
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer tok-123')
    expect(String(init?.body)).not.toContain('tok-123')
  })

  it('throws when GitHub refuses, so the query can try again', async () => {
    const fake = vi.fn<typeof fetch>(async () => new Response('{}', { status: 502 }))
    await expect(fetchPinnedRepos('tok-123', { fetch: fake })).rejects.toThrow('502')
  })
})
