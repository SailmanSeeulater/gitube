import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import HeroMap from '../src/components/HeroMap'
import {
  BRANCHES,
  HOME,
  LINES,
  MAP_H,
  MAX_BEND,
  STATIONS,
  TRUNK_Y,
  along,
  branchPoints,
  clampBend,
  lengthOf,
  paceNear,
  pathOf,
  routePoints,
  springStep,
  stationPoint,
} from '../src/components/heroMotion'
import { DEFAULT_THEME } from '../src/theme/themes'

describe('the demo map', () => {
  it('draws every branch off the trunk at 45 degrees, whichever side it is pulled to', () => {
    for (const id of BRANCHES) {
      for (const bend of [-MAX_BEND, HOME[id], -5, 5, MAX_BEND]) {
        const [from, turn, ...rest] = branchPoints(id, bend)
        expect(from[1]).toBe(TRUNK_Y)
        expect(Math.abs(turn[1] - from[1])).toBe(turn[0] - from[0])
        // and never doubles back, so a pulled line stays a line
        const xs = [from, turn, ...rest].map(([x]) => x)
        expect(xs).toEqual([...xs].sort((a, b) => a - b))
        for (const [, y] of rest) expect(y).toBeLessThanOrEqual(MAP_H)
      }
    }
    expect(pathOf(branchPoints('feature', HOME.feature))).toBe('M72 60L100 32L168 32L196 60')
  })

  it('keeps each tip station on the end of its line as the line bends', () => {
    const bends = { feature: 10, fix: -20, release: 31 }
    for (const station of STATIONS.filter((s) => s.on !== null)) {
      expect(stationPoint(station, bends)).toEqual(branchPoints(station.on!, bends[station.on!]).at(-1))
    }
  })

  it('takes a train from the first station to the end of its line without a jump', () => {
    for (const line of LINES) {
      const route = routePoints(line, line === 'main' ? 0 : HOME[line])
      const length = lengthOf(route)
      let last = along(route, 0)
      expect([last.x, last.y]).toEqual([...route[0]])
      for (let at = 1; at <= length; at++) {
        const now = along(route, at)
        expect(Math.hypot(now.x - last.x, now.y - last.y)).toBeLessThanOrEqual(1.0001)
        last = now
      }
      const end = along(route, length + 50)
      expect([end.x, end.y]).toEqual([...route.at(-1)!])
    }
  })

  it('slows trains at stations and never stops them', () => {
    expect(paceNear(0)).toBeGreaterThan(0)
    expect(paceNear(0)).toBeLessThan(paceNear(8))
    expect(paceNear(16)).toBe(1)
    expect(paceNear(500)).toBe(1)
  })

  it('springs a pulled line home past rest and back, settles exactly, and stays on the map at any frame rate', () => {
    for (const frame of [1 / 120, 1 / 60, 1 / 20]) {
      let spring = { at: MAX_BEND, velocity: 0 }
      let overshot = false
      let seconds = 0
      while ((spring.at !== HOME.feature || spring.velocity !== 0) && seconds < 5) {
        spring = springStep(spring, HOME.feature, frame)
        overshot ||= spring.at < HOME.feature
        expect(Math.abs(spring.at)).toBeLessThanOrEqual(MAX_BEND)
        seconds += frame
      }
      expect(overshot).toBe(true)
      expect(spring).toEqual({ at: HOME.feature, velocity: 0 })
      expect(seconds).toBeLessThan(2.5)
    }
    expect(clampBend(400)).toBe(MAX_BEND)
  })

  it('is one stop for the keyboard, can be paused, and keeps its picture from screen readers', () => {
    const html = renderToStaticMarkup(h(HeroMap, { theme: DEFAULT_THEME }))
    expect(html.match(/tabindex="0"/gi)).toHaveLength(1)
    expect(html).toContain('aria-label="Demo map: send a train down the next branch"')
    expect(html).toContain('aria-label="Pause the map animation"')
    expect(html).toMatch(/<svg[^>]*aria-hidden="true"/)
  })
})
