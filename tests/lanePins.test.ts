import { beforeEach, describe, expect, it } from 'vitest'
import { buildGraph } from '../src/graph'
import { metroLayout, type MetroLayout } from '../src/graph/metro'
import { buildMetroView, exportOptionsFor, metroOptionsFor, pinnedOptionsFor } from '../src/components/metroView'
import { NO_PINS, laneRange, laneText, lineOfBranch, lineOfNode, pinLane, stepLane, type LanePins, type LayoutWithPins } from '../src/components/lanePins'
import { pinKey, pinsOf, useLanePins } from '../src/store/useLanePins'
import { parseRepoFile } from '../src/export/repoFile'
import type { Graph, RepoData, ViewMode } from '../src/types'
import { makeRepo } from './fixtures/repos'

const shipped = import.meta.glob<string>('../public/samples/*.json', { query: '?raw', import: 'default', eager: true })
const sample = (name: string): RepoData => parseRepoFile(shipped[`../public/samples/${name}.json`]).data

/** main, x and y side by side, and `same`, a second branch on x's tip. */
const small = (): RepoData =>
  makeRepo({
    commits: [['a'], ['x1', 'a'], ['y1', 'a'], ['b', 'a'], ['c', 'b'], ['x2', 'x1'], ['y2', 'y1'], ['d', 'c']],
    branches: [
      { name: 'main', tip: 'd', isDefault: true },
      { name: 'x', tip: 'x2' },
      { name: 'x-copy', tip: 'x2' },
      { name: 'y', tip: 'y2' },
      { name: 'old', tip: 'b' },
    ],
  })

interface Map0 {
  graph: Graph
  base: MetroLayout
  withPins: LayoutWithPins
}
function mapOf(data: RepoData, mode: ViewMode = 'skeleton', hidden: string[] = []): Map0 {
  const graph = buildGraph(data, mode, { hiddenBranches: new Set(hidden) })
  const base = metroLayout(graph, data, metroOptionsFor(mode))
  return { graph, base, withPins: (pins) => (pins.size === 0 ? base : metroLayout(graph, data, pinnedOptionsFor(mode, base, pins))) }
}
const shape = (L: MetroLayout) => JSON.stringify([[...L.positions], L.routes, L.runs, L.stubs])

describe('which line moves', () => {
  it('a branch moves its own line, or the one its tip sits on; never the main line', () => {
    const { graph, base } = mapOf(small())
    expect(lineOfBranch(base, graph.nodes, 'x')).toEqual({ branch: 'x', lane: base.lanes.get('x') })
    expect(lineOfBranch(base, graph.nodes, 'x-copy')?.branch).toBe('x')
    for (const name of ['main', 'old', 'nope']) expect(lineOfBranch(base, graph.nodes, name), name).toBeNull()
  })

  it('a plain commit in full view moves the line it is drawn on', () => {
    const { graph, base } = mapOf(small(), 'full')
    const x1 = graph.nodes.find((node) => node.commit.message.includes('x1') || node.id.startsWith('x1'))
    if (!x1) throw new Error('no x1')
    expect(base.stations.get(x1.id)).toBe('commit')
    expect(lineOfNode(base, x1)?.branch).toBe('x')
    for (const node of graph.nodes) if (node.owner === 'main') expect(lineOfNode(base, node)).toBeNull()
  })
})

describe('moving a line', () => {
  it('steps over the main line and stops one lane past the others', () => {
    const { base, withPins } = mapOf(small())
    const [lo, hi] = laneRange(base, 'x')
    let pins: LanePins = NO_PINS
    let layout = base
    const seen: number[] = []
    for (let guard = 0; guard < 20; guard += 1) {
      const next = stepLane(layout, pins, 'x', -1, withPins)
      if (!next) break
      pins = next
      layout = withPins(pins)
      seen.push(layout.lanes.get('x') as number)
    }
    expect(seen).not.toContain(0)
    expect(seen.at(-1)).toBeGreaterThanOrEqual(lo)
    expect(seen).toEqual([...seen].sort((a, b) => b - a))
    expect(pinLane(layout, pins, 'x', hi + 5, withPins)).toBeNull()
    expect(pinLane(layout, pins, 'x', 0, withPins)).toBeNull()
    expect(pinLane(layout, pins, 'main', 1, withPins)).toBeNull()
  })

  it('never pushes a line that is already pinned: that lane is skipped', () => {
    const { base, withPins } = mapOf(small())
    const y = pinLane(base, NO_PINS, 'y', 1, withPins) as LanePins
    const shown = withPins(y)
    expect(shown.lanes.get('y')).toBe(1)
    expect(pinLane(shown, y, 'x', 1, withPins)).toBeNull()
    const below = pinLane(shown, y, 'x', -1, withPins) as LanePins
    const next = stepLane(withPins(below), below, 'x', 1, withPins) as LanePins
    expect(next.get('x')).toBe(2)
    expect(withPins(next).lanes.get('y')).toBe(1)
  })

  for (const [name, mode] of [
    ['junegunn__fzf', 'skeleton'],
    ['junegunn__fzf', 'full'],
    ['vitejs__vite', 'skeleton'],
    ['vitejs__vite', 'full'],
  ] as const) {
    it(`${name} (${mode}): every line can be stepped both ways, and back without a trace`, () => {
      const { base, withPins } = mapOf(sample(name), mode)
      const lines = base.segments.filter((s) => s.kind === 'branch' && s.branch !== null && s.lane !== 0)
      expect(lines.length).toBeGreaterThan(10)
      for (const s of lines) {
        const line = s.branch as string
        let went = 0
        for (const dir of [-1, 1] as const) {
          const out = stepLane(base, NO_PINS, line, dir, withPins)
          if (!out) continue
          went += 1
          const moved = withPins(out)
          expect(moved.lanes.get(line)).toBe(out.get(line))
          const back = pinLane(moved, out, line, s.lane, withPins) as LanePins
          expect(shape(withPins(back)) === shape(base), `${line} back home`).toBe(true)
        }
        expect(went, line).toBeGreaterThan(0)
      }
    })
  }

  it('a pinned line keeps its lane while other branches are hidden and shown, and in full view', () => {
    const data = sample('vitejs__vite')
    const first = mapOf(data)
    const line = first.base.segments.filter((s) => s.kind === 'branch' && s.lane > 1)[3].branch as string
    const pins = stepLane(first.base, NO_PINS, line, -1, first.withPins) as LanePins
    const others = data.branches.map((b) => b.name).filter((n, i) => i % 3 === 0 && n !== line && n !== data.defaultBranch)
    expect(mapOf(data, 'skeleton', others).withPins(pins).lanes.get(line)).toBe(pins.get(line))
    expect(mapOf(data, 'full').withPins(pins).lanes.get(line)).toBe(pins.get(line))
    // hidden itself, its pin waits
    expect(mapOf(data, 'skeleton', [line]).withPins(pins).lanes.has(line)).toBe(false)
  })
})

describe('what is drawn', () => {
  it('moving a line does not shift the lines that stay, and the exports match the screen', () => {
    for (const name of ['junegunn__fzf', 'vitejs__vite']) {
      for (const mode of ['skeleton', 'full'] as const) {
        const data = sample(name)
        const { graph, base, withPins } = mapOf(data, mode)
        const line = base.segments.filter((s) => s.kind === 'branch' && s.lane !== 0)[2]
        const pins = pinLane(base, NO_PINS, line.branch as string, laneRange(base, line.branch as string)[1], withPins) as LanePins
        const layout = withPins(pins)
        const before = buildMetroView(base, graph.nodes)
        const view = { ...buildMetroView(layout, graph.nodes, undefined, base.bounds), base, pins }
        for (const [id, p] of base.positions) {
          const q = layout.positions.get(id)
          if (q?.x === p.x && q.y === p.y) expect(view.targets.get(id)).toEqual(before.targets.get(id))
        }
        const exported = metroLayout(graph, data, exportOptionsFor(mode, view))
        expect([...exported.positions]).toEqual([...layout.positions])
        expect(exported.routes).toEqual(layout.routes)
        expect(exported.labels.length).toBeGreaterThan(0)
        // and without pins, as before
        const plain = metroLayout(graph, data, exportOptionsFor(mode, before))
        expect([...plain.positions]).toEqual([...base.positions])
      }
    }
  })

  it('says where a line is', () => {
    expect(laneText(-2)).toBe('lane 2 above the main line')
    expect(laneText(1)).toBe('lane 1 below the main line')
  })
})

describe('pins for this visit', () => {
  const repo = pinKey('Octo', 'Map')
  const now = () => pinsOf(useLanePins.getState(), repo)
  beforeEach(() => useLanePins.setState({ byRepo: new Map() }))

  it('undo steps back through moves, unpins and a reset', () => {
    const { setPins, unpin, reset, undo } = useLanePins.getState()
    setPins(repo, new Map([['x', 1]]))
    setPins(repo, new Map([['x', 1], ['y', 2]]))
    unpin(repo, 'x')
    expect([...now().pins]).toEqual([['y', 2]])
    reset(repo)
    expect(now().pins.size).toBe(0)
    undo(repo)
    expect([...now().pins]).toEqual([['y', 2]])
    undo(repo)
    undo(repo)
    expect([...now().pins]).toEqual([['x', 1]])
    undo(repo)
    expect(now()).toEqual({ pins: new Map(), past: [] })
    undo(repo)
    expect(now().past).toHaveLength(0)
  })

  it('a change that changes nothing is not a step to undo', () => {
    const { setPins, unpin, reset } = useLanePins.getState()
    reset(repo)
    unpin(repo, 'x')
    setPins(repo, new Map([['x', 1]]))
    setPins(repo, new Map([['x', 1]]))
    expect(now().past).toHaveLength(1)
  })

  it('each repo has its own, whatever the case of its name', () => {
    useLanePins.getState().setPins(repo, new Map([['x', 1]]))
    expect(pinsOf(useLanePins.getState(), pinKey('octo', 'MAP')).pins.get('x')).toBe(1)
    expect(pinsOf(useLanePins.getState(), pinKey('octo', 'other')).pins.size).toBe(0)
    expect(pinsOf(useLanePins.getState(), null).pins.size).toBe(0)
  })
})
