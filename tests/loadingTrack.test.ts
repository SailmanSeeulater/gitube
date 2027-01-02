import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import LoadingMap from '../src/components/LoadingMap'
import { SIDINGS, TRACK_FROM, TRACK_H, TRACK_TO, TRACK_Y, advance, headAt, loadShare, sidingLaid, sidingPoints } from '../src/components/loadingTrack'
import { THEMES } from '../src/theme/themes'
import type { FetchProgress } from '../src/types'

const at = (stage: FetchProgress['stage'], done = 0, total = 0) => loadShare({ stage, done, total })

describe('the loading line', () => {
  it('only moves on through a repo’s stages and a person’s', () => {
    const repo = [loadShare(null), at('repo'), at('repo', 1, 1), at('branches', 30, 30), at('compare', 0, 29), at('compare', 15, 29), at('compare', 29, 29), at('trunk', 100, 500), at('trunk', 500, 500), at('done', 1, 1)]
    const person = [loadShare(null), at('user', 1, 1), at('repos', 100, 100), at('windows', 2, 15), at('windows', 15, 15), at('done', 1, 1)]
    for (const shares of [repo, person]) {
      expect(shares).toEqual([...shares].sort((a, b) => a - b))
      expect(shares.at(-1)).toBe(1)
      // the line never looks finished before the fetch is
      expect(Math.max(...shares.slice(0, -1))).toBeLessThan(1)
    }
  })

  it('takes odd counts in its stride', () => {
    expect(at('compare', 40, 29)).toBeCloseTo(at('compare', 29, 29))
    expect(at('compare', 0, 0)).toBe(at('branches'))
  })

  it('catches up with the fetch without passing it, however slow the frames', () => {
    for (const seconds of [0.004, 0.016, 0.05, 1]) {
      let head = TRACK_FROM
      const target = headAt(0.5)
      for (let t = 0; t < 4; t += seconds) {
        const next = advance(head, target, seconds)
        expect(next).toBeGreaterThanOrEqual(head)
        expect(next).toBeLessThanOrEqual(target)
        head = next
      }
      expect(head).toBe(target)
    }
  })

  it('has every branch laid, and on the picture, by the time the line is', () => {
    for (const siding of SIDINGS) {
      expect(sidingLaid(siding, siding.fork)).toBe(0)
      expect(sidingLaid(siding, TRACK_TO)).toBe(1)
      for (const [x, y] of sidingPoints(siding)) {
        expect(x).toBeLessThanOrEqual(TRACK_TO)
        expect(y).toBeGreaterThan(8)
        expect(y).toBeLessThan(TRACK_H - 8)
      }
    }
  })

  it('keeps branches on one side of the trunk apart', () => {
    for (const side of [-1, 1]) {
      const same = SIDINGS.filter((s) => Math.sign(s.bend) === side)
      same.slice(1).forEach((s, i) => expect(s.fork).toBeGreaterThan(same[i].end))
    }
    expect(sidingPoints(SIDINGS[0]).at(-1)).toEqual([SIDINGS[0].end, TRACK_Y])
  })

  it('says what is loading, and hides the drawing from screen readers', () => {
    const html = renderToStaticMarkup(h(LoadingMap, { name: 'junegunn/fzf', theme: THEMES[0] }))
    expect(html).toMatch(/role="status"[^>]*>loading junegunn\/fzf…/)
    expect(html).toMatch(/<svg[^>]*aria-hidden="true"/)
  })
})
