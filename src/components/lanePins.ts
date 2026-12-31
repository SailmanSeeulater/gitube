/**
 * Moving a branch's line to another lane of the metro map by hand: which line a branch or station
 * belongs to, and which lanes it can go to. Pure: the layouts to try come from the caller.
 *
 * Lines move up and down only (left to right is the order of history), never onto lane 0 (the main
 * line's), and never onto a lane that a line already pinned needs at the same time.
 */
import type { MetroLayout, MetroSegment } from '../graph/metro'

/** Line (the branch that names it) -> the lane it was moved to, the latest move last. */
export type LanePins = ReadonlyMap<string, number>
export const NO_PINS: LanePins = new Map()

/** The metro layout of the graph on show with these pins (see MetroOptions.pins). */
export type LayoutWithPins = (pins: LanePins) => MetroLayout

export interface MetroLine {
  /** the branch that names the line, and its pin */
  branch: string
  lane: number
}

function segmentOf(layout: MetroLayout, line: string): MetroSegment | undefined {
  return layout.segments.find((s) => s.kind === 'branch' && s.branch === line)
}

function movable(s: MetroSegment | undefined): MetroLine | null {
  return s && s.kind === 'branch' && s.branch !== null && s.lane !== 0 ? { branch: s.branch, lane: s.lane } : null
}

/** The line a station or plain commit is on, or null when it cannot be moved (the main line, a deleted branch). */
export function lineOfNode(layout: MetroLayout, node: { id: string; owner: string }): MetroLine | null {
  const at = layout.segments.find((s) => s.nodes.includes(node.id))
  if (at) return movable(at)
  // a plain commit (full view) is on no segment's list: it sits on its owner's line
  const own = segmentOf(layout, node.owner)
  const p = layout.positions.get(node.id)
  return own && p && p.y === own.lane && p.x >= own.x0 && p.x <= own.x1 ? movable(own) : null
}

/** The line a branch is drawn on: its own, or the one its tip sits on. Null when that cannot be moved. */
export function lineOfBranch(layout: MetroLayout, nodes: ReadonlyArray<{ id: string; owner: string; tips: readonly string[] }>, branch: string): MetroLine | null {
  const own = segmentOf(layout, branch)
  if (own) return movable(own)
  const tip = nodes.find((node) => node.tips.includes(branch))
  return tip ? lineOfNode(layout, tip) : null
}

/** The lanes a line may go to: up to one beyond the others' outermost lanes, on either side. */
export function laneRange(layout: MetroLayout, line: string): [number, number] {
  let lo = 0
  let hi = 0
  for (const s of layout.segments) {
    if (s.branch === line) continue
    lo = Math.min(lo, Math.floor(s.lane))
    hi = Math.max(hi, Math.ceil(s.lane))
  }
  return [lo - 1, hi + 1]
}

/** The pins after moving a line to a lane, or null when it cannot go there. `layout` is the one on show, made with `pins`. */
export function pinLane(layout: MetroLayout, pins: LanePins, line: string, lane: number, layoutWith: LayoutWithPins): LanePins | null {
  const [lo, hi] = laneRange(layout, line)
  if (!Number.isInteger(lane) || lane === 0 || lane < lo || lane > hi || !movable(segmentOf(layout, line))) return null
  const next = new Map(pins)
  next.delete(line)
  next.set(line, lane)
  const moved = layoutWith(next)
  if (segmentOf(moved, line)?.lane !== lane) return null
  for (const [other, at] of pins) {
    if (other !== line && segmentOf(layout, other)?.lane === at && segmentOf(moved, other)?.lane !== at) return null
  }
  return next
}

/** One step up (-1) or down (+1), past the main line and any lane a pinned line holds; null at the edge. */
export function stepLane(layout: MetroLayout, pins: LanePins, line: string, dir: -1 | 1, layoutWith: LayoutWithPins): LanePins | null {
  const from = segmentOf(layout, line)?.lane
  if (from === undefined || from === 0) return null
  const [lo, hi] = laneRange(layout, line)
  for (let lane = from + dir; lane >= lo && lane <= hi; lane += dir) {
    const next = lane === 0 ? null : pinLane(layout, pins, line, lane, layoutWith)
    if (next) return next
  }
  return null
}

/** 'lane 2 above the main line', for the lane bar and screen readers. */
export function laneText(lane: number): string {
  return lane === 0 ? 'the main line' : `lane ${Math.abs(lane)} ${lane < 0 ? 'above' : 'below'} the main line`
}
