/**
 * The loading screen's line, as numbers: how far along a fetch is, and how much of the little map
 * that much track shows. LoadingMap.tsx draws it. Pure, in the units of its 320 x 88 viewBox.
 */
import type { FetchProgress } from '../types'
import type { Point } from './heroMotion'

export const TRACK_W = 320
export const TRACK_H = 88
export const TRACK_Y = 44
export const TRACK_FROM = 12
export const TRACK_TO = 308

export interface Siding {
  fork: number
  /** how far its own stretch sits from the trunk: up is negative */
  bend: number
  end: number
  /** it runs back into the trunk at `end`, rather than stopping at a tip there */
  merges: boolean
}

/** The branches the line grows as it goes, left to right. On either side, one ends before the next forks. */
export const SIDINGS: readonly Siding[] = [
  { fork: 48, bend: -26, end: 138, merges: true },
  { fork: 88, bend: 24, end: 158, merges: false },
  { fork: 162, bend: -22, end: 226, merges: false },
  { fork: 184, bend: 26, end: 274, merges: true },
  { fork: 240, bend: -28, end: 294, merges: false },
]

export function sidingPoints({ fork, bend, end, merges }: Siding): Point[] {
  const run = Math.abs(bend)
  const y = TRACK_Y + bend
  const points: Point[] = [[fork, TRACK_Y], [fork + run, y]]
  if (merges) points.push([end - run, y], [end, TRACK_Y])
  else points.push([end, y])
  return points
}

/** How much of a siding is laid, 0 to 1, once the trunk has reached `head`. */
export const sidingLaid = ({ fork, end }: Siding, head: number): number => clamp01((head - fork) / (end - fork))

/** Where the trunk ends for a share of the work done. */
export const headAt = (share: number): number => TRACK_FROM + (TRACK_TO - TRACK_FROM) * clamp01(share)

/**
 * How far along a fetch is, 0 to 1, from what it last reported. Comparing branches is nearly all of
 * a repo's requests, and reading contributions most of a person's, so they get most of the line. The
 * listings know no total until they end, so each is one fixed stop.
 */
export function loadShare(progress: Pick<FetchProgress, 'stage' | 'done' | 'total'> | null): number {
  if (progress === null) return 0.04
  const { stage, done, total } = progress
  const part = total > 0 ? clamp01(done / total) : 0
  switch (stage) {
    case 'repo':
    case 'user':
      return 0.04 + 0.06 * part
    case 'branches':
      return 0.16
    case 'compare':
      return 0.16 + 0.7 * part
    case 'trunk':
      return 0.86 + 0.1 * part
    case 'repos':
      return 0.3
    case 'events':
    case 'windows':
      return 0.3 + 0.66 * part
    case 'done':
      return 1
  }
}

/** The trunk's end on its way to `target`: quick while far behind, easing in, and never past it. */
export function advance(head: number, target: number, seconds: number): number {
  const gap = target - head
  const step = Math.max(Math.abs(gap) * 3.5, 10) * seconds
  return Math.abs(gap) <= step ? target : head + Math.sign(gap) * step
}

function clamp01(n: number): number {
  return Math.min(1, Math.max(0, n))
}
