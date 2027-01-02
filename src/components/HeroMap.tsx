import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { blendHex } from '../theme/colour'
import type { Theme } from '../theme/themes'
import {
  BRANCHES,
  HOME,
  LINES,
  MAP_H,
  MAP_W,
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
  type BranchId,
  type LineId,
  type Spring,
} from './heroMotion'
import { PauseIcon, PlayIcon } from './icons'

/** Trains on the map at most: two on the timetable, the rest sent by clicks. */
const TRAINS = 4
/** Units a second: the timetable's trains, and one a visitor sends. */
const CRUISE = 46
const EXPRESS = 120
/** Seconds between the timetable's departures, and before the first (the lines draw themselves in first). */
const HEADWAY = 3.2
const FIRST_DEPARTURE = 1.2
/** A train fades in and out over this many units at the ends of its route. */
const FADE = 12
/** A press that moves less than this many pixels is a click, not a pull. */
const CLICK_SLOP = 4

interface Train {
  line: LineId
  at: number
  /** sent by a visitor, so it runs as an express, even while the timetable is paused */
  sent: boolean
}

interface Pull {
  id: BranchId
  pointer: number
  fromY: number
  fromBend: number
  moved: boolean
}

/** Everything that moves. Held outside React: a frame writes a few attributes and renders nothing. */
interface Motion {
  springs: Record<BranchId, Spring>
  trains: (Train | null)[]
  /** how excited each station is, 1 as a train arrives, fading to 0 */
  pulses: number[]
  next: number
  untilNext: number
  pull: Pull | null
}

const atRest = (id: BranchId): Spring => ({ at: HOME[id], velocity: 0 })
const newMotion = (): Motion => ({
  springs: { feature: atRest('feature'), fix: atRest('fix'), release: atRest('release') },
  trains: Array.from({ length: TRAINS }, () => null),
  pulses: STATIONS.map(() => 0),
  next: 0,
  untilNext: FIRST_DEPARTURE,
  pull: null,
})

const prefersStill = () =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** Where each line's name goes, beside its own stretch. */
const LABEL: Record<LineId, { x: number; dy: number }> = {
  main: { x: 45, dy: 20 },
  feature: { x: 134, dy: -11 },
  fix: { x: 202, dy: 18 },
  release: { x: 262, dy: -13 },
}

/**
 * What gitube draws, in the active theme's colours: a trunk with three branches, one merging back.
 * The lines draw themselves in once, then trains run them. Pointing at a line names it and gives it
 * a twang, pulling one bends it until it is let go, and a click sends a train down it. From the
 * keyboard the whole map is one button, sending a train down the next line at each press.
 *
 * It stops while it is scrolled out of sight or paused, and never starts by itself for someone who
 * asked their system for less motion. It is for show: nothing here is needed to use gitube.
 */
export default function HeroMap({ theme }: { theme: Theme }) {
  const [running, setRunning] = useState(() => !prefersStill())
  const [active, setActive] = useState<LineId | null>(null)
  const motion = useRef<Motion | null>(null)
  motion.current ??= newMotion()

  const svg = useRef<SVGSVGElement>(null)
  const linePaths = useRef<Partial<Record<BranchId, SVGPathElement | null>>>({})
  const hitPaths = useRef<Partial<Record<BranchId, SVGPathElement | null>>>({})
  const labels = useRef<Partial<Record<LineId, SVGTextElement | null>>>({})
  const stationEls = useRef<(SVGGElement | null)[]>([])
  const trainEls = useRef<(SVGRectElement | null)[]>([])
  /** starts the frame loop if it is not going; set by the effect below */
  const wake = useRef<() => void>(() => {})

  useEffect(() => {
    const m = motion.current!
    let frame = 0
    let last = 0
    let visible = true

    const bends = () => ({ feature: m.springs.feature.at, fix: m.springs.fix.at, release: m.springs.release.at })

    const drawBranch = (id: BranchId) => {
      const d = pathOf(branchPoints(id, m.springs[id].at))
      linePaths.current[id]?.setAttribute('d', d)
      hitPaths.current[id]?.setAttribute('d', d)
      labels.current[id]?.setAttribute('y', String(TRUNK_Y + m.springs[id].at + LABEL[id].dy))
    }
    const drawStation = (i: number) => {
      const [x, y] = stationPoint(STATIONS[i], bends())
      stationEls.current[i]?.setAttribute('transform', `translate(${x} ${y.toFixed(2)}) scale(${(1 + 0.38 * m.pulses[i]).toFixed(3)})`)
    }

    /** Moves everything on by `seconds`; false once nothing is left moving. */
    const step = (seconds: number): boolean => {
      let busy = false
      for (const id of BRANCHES) {
        const spring = m.springs[id]
        if (m.pull?.id !== id && (spring.at !== HOME[id] || spring.velocity !== 0)) {
          m.springs[id] = springStep(spring, HOME[id], seconds)
          busy = true
          drawBranch(id)
          STATIONS.forEach((s, i) => s.on === id && drawStation(i))
        }
      }

      if (running) {
        busy = true
        m.untilNext -= seconds
        if (m.untilNext <= 0) {
          m.untilNext = HEADWAY
          // the last place is kept for a visitor's train
          const free = m.trains.slice(0, TRAINS - 1).indexOf(null)
          if (free !== -1) m.trains[free] = { line: LINES[m.next++ % LINES.length], at: 0, sent: false }
        }
      }

      const here = bends()
      const spots = STATIONS.map((s) => stationPoint(s, here))
      m.trains.forEach((train, t) => {
        const el = trainEls.current[t]
        if (!train || !el) return
        // paused: the timetable's trains wait where they are, and a visitor's still runs
        if (!running && !train.sent) return
        busy = true
        const route = routePoints(train.line, train.line === 'main' ? 0 : here[train.line])
        const length = lengthOf(route)
        const before = along(route, train.at)
        const gap = Math.min(...spots.map(([x, y]) => Math.hypot(x - before.x, y - before.y)))
        train.at += (train.sent ? EXPRESS : CRUISE) * paceNear(gap) * seconds
        if (train.at >= length) {
          m.trains[t] = null
          el.setAttribute('opacity', '0')
          return
        }
        const { x, y, angle } = along(route, train.at)
        el.style.fill = `var(--train-${train.line})`
        el.setAttribute('transform', `translate(${x.toFixed(2)} ${y.toFixed(2)}) rotate(${angle.toFixed(1)})`)
        el.setAttribute('opacity', Math.min(1, train.at / FADE, (length - train.at) / FADE).toFixed(2))
        spots.forEach(([sx, sy], i) => {
          if (Math.hypot(sx - x, sy - y) < 4) m.pulses[i] = 1
        })
      })

      m.pulses.forEach((pulse, i) => {
        if (pulse === 0) return
        busy = true
        m.pulses[i] = pulse < 0.01 ? 0 : pulse * Math.exp(-5 * seconds)
        drawStation(i)
      })
      return busy
    }

    const tick = (now: number) => {
      // a tab that slept picks up where it left off, rather than leaping
      const seconds = Math.min(0.05, (now - last) / 1000)
      last = now
      frame = step(seconds) && visible ? requestAnimationFrame(tick) : 0
    }
    const start = () => {
      if (frame !== 0 || !visible) return
      last = performance.now()
      frame = requestAnimationFrame(tick)
    }
    wake.current = start

    const observer =
      typeof IntersectionObserver === 'undefined'
        ? null
        : new IntersectionObserver(([entry]) => {
            visible = entry.isIntersecting
            if (visible) start()
          })
    if (svg.current) observer?.observe(svg.current)
    start()
    return () => {
      cancelAnimationFrame(frame)
      observer?.disconnect()
      wake.current = () => {}
    }
  }, [running])

  const sendTrain = useCallback((line: LineId) => {
    const m = motion.current!
    // someone who asked for less motion, and has not pressed play, gets the name and no train
    if (prefersStill() && !running) return
    const free = m.trains.lastIndexOf(null)
    m.trains[free === -1 ? TRAINS - 1 : free] = { line, at: 0, sent: true }
    wake.current()
  }, [running])

  const bendTo = (id: BranchId, bend: number) => {
    motion.current!.springs[id] = { at: clampBend(bend), velocity: 0 }
    const d = pathOf(branchPoints(id, clampBend(bend)))
    linePaths.current[id]?.setAttribute('d', d)
    hitPaths.current[id]?.setAttribute('d', d)
    labels.current[id]?.setAttribute('y', String(TRUNK_Y + clampBend(bend) + LABEL[id].dy))
    STATIONS.forEach((s, i) => {
      if (s.on === id) stationEls.current[i]?.setAttribute('transform', `translate(${s.x} ${TRUNK_Y + clampBend(bend)})`)
    })
  }

  /** the line the mouse has just come onto, until its first move there says how hard it was brushed */
  const brushed = useRef<BranchId | null>(null)
  const onEnter = (line: LineId) => (event: PointerEvent) => {
    if (motion.current!.pull) return
    setActive(line)
    brushed.current = line !== 'main' && event.pointerType === 'mouse' && !prefersStill() ? line : null
  }
  /**
   * Brushing past a line sets it ringing, the way the pointer was going. It takes a real move: a
   * ringing line can also come to a still pointer, and setting it off again would never end.
   */
  const ring = (event: PointerEvent) => {
    const id = brushed.current
    if (!id || event.movementY === 0) return
    brushed.current = null
    const spring = motion.current!.springs[id]
    if (Math.abs(spring.velocity) > 20) return
    spring.velocity = Math.sign(event.movementY) * Math.min(150, 60 + Math.abs(event.movementY) * 8)
    wake.current()
  }
  const onLeave = () => {
    if (!motion.current!.pull) setActive(null)
  }
  const onDown = (line: LineId) => (event: PointerEvent<SVGPathElement>) => {
    if (event.button !== 0) return
    setActive(line)
    if (line === 'main') return
    event.currentTarget.setPointerCapture(event.pointerId)
    motion.current!.pull = { id: line, pointer: event.pointerId, fromY: event.clientY, fromBend: motion.current!.springs[line].at, moved: false }
  }
  const onMove = (event: PointerEvent) => {
    const pull = motion.current!.pull
    if (!pull) ring(event)
    if (!pull || pull.pointer !== event.pointerId || !svg.current) return
    const pixels = event.clientY - pull.fromY
    if (!pull.moved && Math.abs(pixels) < CLICK_SLOP) return
    pull.moved = true
    bendTo(pull.id, pull.fromBend + (pixels * MAP_H) / svg.current.getBoundingClientRect().height)
  }
  /** Let go, or taken away by a touch that turned into a scroll: the line springs home. */
  const release = (event: PointerEvent) => {
    const m = motion.current!
    if (!m.pull || m.pull.pointer !== event.pointerId) return
    const { id } = m.pull
    m.pull = null
    if (event.pointerType !== 'mouse') setActive(null)
    if (prefersStill()) bendTo(id, HOME[id])
    else wake.current()
  }
  const wasPull = useRef(false)
  const onUp = (event: PointerEvent) => {
    wasPull.current = motion.current!.pull?.moved ?? false
    release(event)
  }
  const onClick = (line: LineId) => () => {
    if (wasPull.current) {
      wasPull.current = false
      return
    }
    sendTrain(line)
  }

  const keyLine = useRef(-1)
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    keyLine.current = (keyLine.current + 1) % LINES.length
    setActive(LINES[keyLine.current])
    sendTrain(LINES[keyLine.current])
  }

  const [a, b, c] = theme.branchColors
  const colour: Record<LineId, string> = { main: theme.accent, feature: a, fix: b, release: c }
  // a train is a light on its line: the line's own colour, brought toward the ink of the stations
  const trainColours = Object.fromEntries(LINES.map((line) => [`--train-${line}`, blendHex(theme.stationRing, colour[line], 0.6)]))
  const drawDelay: Record<LineId, number> = { main: 0, feature: 260, fix: 420, release: 580 }
  const stationDelay = [0, 500, 620, 700, 780, 820, 900, 1000]
  const shade = (line: LineId) => (active === null || active === line ? 1 : 0.3)

  return (
    <div className="group relative w-[min(320px,78vw)]">
      <div
        role="button"
        tabIndex={0}
        aria-label="Demo map: send a train down the next branch"
        onKeyDown={onKeyDown}
        onBlur={() => setActive(null)}
        className="rounded-xl"
      >
        {/* pan-y: on a touch screen a swipe that starts here still scrolls the page */}
        <svg
          ref={svg}
          viewBox={`0 0 ${MAP_W} ${MAP_H}`}
          aria-hidden
          focusable="false"
          style={trainColours}
          className="block h-auto w-full select-none overflow-visible [touch-action:pan-y]"
        >
          <g fill="none" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round">
            {LINES.map((line) => (
              <g key={line} style={{ opacity: shade(line), transition: 'opacity 160ms' }}>
                <path
                  ref={line === 'main' ? undefined : (el) => void (linePaths.current[line] = el)}
                  d={pathOf(line === 'main' ? routePoints('main', 0) : branchPoints(line, HOME[line]))}
                  stroke={colour[line]}
                  pathLength={1}
                  className="ui-draw"
                  style={{ animationDelay: `${drawDelay[line]}ms` }}
                />
              </g>
            ))}
          </g>
          {/* under the stations, so a train goes through a platform rather than over it */}
          {Array.from({ length: TRAINS }, (_, i) => (
            <rect
              key={i}
              ref={(el) => void (trainEls.current[i] = el)}
              x="-8"
              y="-3.5"
              width="16"
              height="7"
              rx="3.5"
              opacity="0"
            />
          ))}
          {STATIONS.map((station, i) => {
            const [x, y] = stationPoint(station, HOME)
            const tip = station.on !== null || station.id === 'end'
            return (
              <g key={station.id} ref={(el) => void (stationEls.current[i] = el)} transform={`translate(${x} ${y})`}>
                <circle
                  r={station.id === 'end' ? 7 : tip ? 6 : 5.5}
                  fill={tip ? colour[station.on ?? 'main'] : theme.canvas}
                  stroke={tip ? undefined : theme.stationRing}
                  strokeWidth={tip ? undefined : 2.5}
                  className="ui-fade"
                  style={{ animationDelay: `${stationDelay[i]}ms` }}
                />
              </g>
            )
          })}
          {LINES.map((line) => (
            <text
              key={line}
              ref={(el) => void (labels.current[line] = el)}
              x={LABEL[line].x}
              y={TRUNK_Y + (line === 'main' ? 0 : HOME[line]) + LABEL[line].dy}
              textAnchor="middle"
              fontSize="11"
              fontWeight="600"
              fill={theme.stationRing}
              stroke={theme.canvas}
              strokeWidth="4"
              strokeLinejoin="round"
              paintOrder="stroke"
              className="pointer-events-none font-mono"
              style={{ opacity: active === line ? 1 : 0, transition: 'opacity 160ms' }}
            >
              {line}
            </text>
          ))}
          {/* what the pointer meets: the same lines, wide enough for a finger */}
          <g fill="none" stroke="transparent" strokeWidth="20" strokeLinecap="round" pointerEvents="stroke">
            {LINES.map((line) => (
              <path
                key={line}
                ref={line === 'main' ? undefined : (el) => void (hitPaths.current[line] = el)}
                d={pathOf(line === 'main' ? routePoints('main', 0) : branchPoints(line, HOME[line]))}
                onPointerEnter={onEnter(line)}
                onPointerLeave={onLeave}
                onPointerDown={onDown(line)}
                onPointerMove={onMove}
                onPointerUp={onUp}
                onPointerCancel={release}
                onClick={onClick(line)}
                style={{ cursor: line === 'main' ? 'pointer' : 'grab' }}
              />
            ))}
          </g>
        </svg>
      </div>
      <button
        type="button"
        onClick={() => setRunning((on) => !on)}
        aria-label={running ? 'Pause the map animation' : 'Play the map animation'}
        title={running ? 'Pause' : 'Play'}
        className="ui-hit ui-press absolute -bottom-2 -right-2 flex h-7 w-7 items-center justify-center rounded-lg text-ui-muted opacity-0 hover:text-ui-text focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100"
        style={{ position: 'absolute' }}
      >
        {running ? <PauseIcon size={13} /> : <PlayIcon size={13} />}
      </button>
    </div>
  )
}
