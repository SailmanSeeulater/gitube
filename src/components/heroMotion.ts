/**
 * The start screen's little demo map, as numbers: where its lines run for a given bend, where a
 * train is along a route, and how a pulled line springs back. HeroMap.tsx draws it.
 *
 * Pure, in the units of the map's 320 x 104 viewBox.
 */

export const TRUNK_Y = 60
export const MAP_W = 320
export const MAP_H = 104

export type LineId = 'main' | 'feature' | 'fix' | 'release'
export type BranchId = Exclude<LineId, 'main'>
export type Point = readonly [x: number, y: number]

/** How far each branch's own stretch sits from the trunk at rest: up is negative. */
export const HOME: Record<BranchId, number> = { feature: -28, fix: 24, release: -24 }
export const BRANCHES: readonly BranchId[] = ['feature', 'fix', 'release']
export const LINES: readonly LineId[] = ['main', ...BRANCHES]
/** The furthest a line can be pulled from the trunk, either side: the map's edge less a station. */
export const MAX_BEND = 38

const FORK: Record<BranchId, number> = { feature: 72, fix: 132, release: 222 }
/** where a branch ends: back on the trunk for the merged one, at its own tip for the others */
const END: Record<BranchId, number> = { feature: 196, fix: 234, release: 286 }
const TRUNK_FROM = 18
const TRUNK_TO = 302

/** A branch's corners: off the trunk at 45 degrees, along its own stretch, and back if it merged. */
export function branchPoints(id: BranchId, bend: number): Point[] {
  const run = Math.abs(bend)
  const y = TRUNK_Y + bend
  const points: Point[] = [
    [FORK[id], TRUNK_Y],
    [FORK[id] + run, y],
  ]
  if (id === 'feature') points.push([END[id] - run, y], [END[id], TRUNK_Y])
  else points.push([END[id], y])
  return points
}

export function pathOf(points: readonly Point[]): string {
  return points.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${round(x)} ${round(y)}`).join('')
}

const round = (n: number) => Math.round(n * 100) / 100

/** The way a train takes to ride a line end to end: in along the trunk, over the branch, and out if it merged. */
export function routePoints(line: LineId, bend: number): Point[] {
  if (line === 'main') return [[TRUNK_FROM, TRUNK_Y], [TRUNK_TO, TRUNK_Y]]
  const route: Point[] = [[TRUNK_FROM, TRUNK_Y], ...branchPoints(line, bend)]
  if (line === 'feature') route.push([TRUNK_TO, TRUNK_Y])
  return route
}

export interface Station {
  id: string
  /** the line whose bend moves it; null for one on the trunk */
  on: BranchId | null
  x: number
}

export const STATIONS: readonly Station[] = [
  { id: 'start', on: null, x: TRUNK_FROM },
  { id: 'fork-feature', on: null, x: FORK.feature },
  { id: 'fork-fix', on: null, x: FORK.fix },
  { id: 'merge-feature', on: null, x: END.feature },
  { id: 'fork-release', on: null, x: FORK.release },
  { id: 'end', on: null, x: TRUNK_TO },
  { id: 'tip-fix', on: 'fix', x: END.fix },
  { id: 'tip-release', on: 'release', x: END.release },
]

export function stationPoint(station: Station, bends: Readonly<Record<BranchId, number>>): Point {
  return [station.x, TRUNK_Y + (station.on === null ? 0 : bends[station.on])]
}

export function lengthOf(points: readonly Point[]): number {
  let total = 0
  for (let i = 1; i < points.length; i++) total += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1])
  return total
}

/** The spot `distance` along the points, and the heading there in degrees. Clamped to the ends. */
export function along(points: readonly Point[], distance: number): { x: number; y: number; angle: number } {
  let left = Math.max(0, distance)
  for (let i = 1; i < points.length; i++) {
    const [ax, ay] = points[i - 1]
    const [bx, by] = points[i]
    const length = Math.hypot(bx - ax, by - ay)
    if (length === 0) continue
    if (left <= length || i === points.length - 1) {
      const t = Math.min(1, left / length)
      return { x: ax + (bx - ax) * t, y: ay + (by - ay) * t, angle: (Math.atan2(by - ay, bx - ax) * 180) / Math.PI }
    }
    left -= length
  }
  const [x, y] = points[points.length - 1]
  return { x, y, angle: 0 }
}

/** A train eases off within this many units of a station, to SLOWEST of its speed at the platform. */
const BRAKING = 16
const SLOWEST = 0.3

/** How much of its full speed a train runs at, `gap` units from the nearest station. */
export function paceNear(gap: number): number {
  const t = Math.min(1, Math.max(0, gap / BRAKING))
  return SLOWEST + (1 - SLOWEST) * t * t * (3 - 2 * t)
}

export interface Spring {
  /** where it is, and how fast it is moving (units a second) */
  at: number
  velocity: number
}

const STIFFNESS = 260
const DAMPING = 9

/** One step of a pulled line's way home: it overshoots a few times, like a plucked string, and settles exactly. */
export function springStep({ at, velocity }: Spring, home: number, seconds: number): Spring {
  // short steps, so a slow frame cannot throw the line off the map
  const steps = Math.max(1, Math.ceil(seconds / 0.008))
  const dt = seconds / steps
  for (let i = 0; i < steps; i++) {
    velocity += ((home - at) * STIFFNESS - velocity * DAMPING) * dt
    at += velocity * dt
  }
  if (Math.abs(at - home) < 0.05 && Math.abs(velocity) < 0.5) return { at: home, velocity: 0 }
  return { at: clampBend(at), velocity }
}

export const clampBend = (bend: number) => Math.min(MAX_BEND, Math.max(-MAX_BEND, bend))
