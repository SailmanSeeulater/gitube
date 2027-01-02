import { useEffect, useRef } from 'react'
import { useAppStore } from '../store/useAppStore'
import { blendHex } from '../theme/colour'
import type { Theme } from '../theme/themes'
import { pathOf } from './heroMotion'
import {
  SIDINGS,
  TRACK_FROM,
  TRACK_H,
  TRACK_TO,
  TRACK_W,
  TRACK_Y,
  advance,
  headAt,
  loadShare,
  sidingLaid,
  sidingPoints,
} from './loadingTrack'

/** Units a second the train runs at, and how far from either end of its run it fades. */
const TRAIN_SPEED = 90
const FADE = 14
/** Seconds between one train reaching the end of the track and the next setting off. */
const TURNAROUND = 0.35
/** How fast a station settles after it opens: a share of its swell a second. */
const SETTLE = 3.5

const prefersStill = () =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

/**
 * What shows while a repo or a person loads: a metro line laid as far as the fetch has got. Its
 * branches grow and its stations open as the line passes them, and a train keeps running to the end
 * of the track, so a slow answer from GitHub still looks alive. With less motion asked for, the line
 * only moves on with the fetch, and no train runs.
 *
 * The frames write attributes through refs and read the progress from the store, so nothing here
 * renders again as requests land. The status strip has the numbers.
 */
export default function LoadingMap({ name, theme }: { /** 'owner/repo', or a login */ name: string; theme: Theme }) {
  const trunk = useRef<SVGPathElement>(null)
  const end = useRef<SVGCircleElement>(null)
  const train = useRef<SVGRectElement>(null)
  const branches = useRef<(SVGPathElement | null)[]>([])
  const forks = useRef<(SVGCircleElement | null)[]>([])
  const tips = useRef<(SVGCircleElement | null)[]>([])

  useEffect(() => {
    let head = TRACK_FROM
    const swell = { forks: SIDINGS.map(() => 0), tips: SIDINGS.map(() => 0) }

    /** Opens or shuts a station, and gives one that has just opened a swell that dies down. */
    const station = (el: SVGCircleElement | null, swells: number[], i: number, open: boolean, seconds: number) => {
      if (!el) return
      const wasOpen = el.getAttribute('opacity') === '1'
      swells[i] = open && !wasOpen ? 1 : Math.max(0, swells[i] - SETTLE * seconds)
      el.setAttribute('opacity', open ? '1' : '0')
      el.style.transform = `scale(${(1 + 0.4 * swells[i]).toFixed(3)})`
    }

    const draw = (seconds: number) => {
      trunk.current?.setAttribute('d', `M${TRACK_FROM} ${TRACK_Y}H${head.toFixed(2)}`)
      end.current?.setAttribute('cx', head.toFixed(2))
      SIDINGS.forEach((siding, i) => {
        const laid = sidingLaid(siding, head)
        const branch = branches.current[i]
        branch?.setAttribute('stroke-dashoffset', (1 - laid).toFixed(4))
        // a round cap would leave a dot where a branch has yet to start
        branch?.setAttribute('opacity', laid > 0 ? '1' : '0')
        station(forks.current[i], swell.forks, i, laid > 0, seconds)
        station(tips.current[i], swell.tips, i, laid === 1, seconds)
      })
    }

    const target = () => headAt(loadShare(useAppStore.getState().progress))

    if (prefersStill()) {
      const jump = () => {
        head = target()
        draw(1)
      }
      jump()
      return useAppStore.subscribe((state, before) => {
        if (state.progress !== before.progress) jump()
      })
    }

    let frame = 0
    let last = 0
    let at = TRACK_FROM
    const tick = (now: number) => {
      // a tab back from the background carries on rather than leaping ahead
      const seconds = last === 0 ? 0 : Math.min(0.05, (now - last) / 1000)
      last = now
      head = advance(head, target(), seconds)
      draw(seconds)
      at += TRAIN_SPEED * seconds
      if (at > head + TRAIN_SPEED * TURNAROUND) at = TRACK_FROM
      const shown = Math.max(0, Math.min(1, (at - TRACK_FROM) / FADE, (head - at) / FADE))
      train.current?.setAttribute('opacity', shown.toFixed(2))
      train.current?.setAttribute('transform', `translate(${Math.min(at, head).toFixed(2)} ${TRACK_Y})`)
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [])

  const colour = (i: number) => theme.branchColors[i]
  const ring = { fill: theme.canvas, stroke: theme.stationRing, strokeWidth: 2.5 }
  // a station swells about its own middle
  const own = { transformBox: 'fill-box', transformOrigin: 'center' } as const

  return (
    // late by a moment, so a copy opened from this browser's cache doesn't flash it
    <div className="ui-fade pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-4 [animation-delay:120ms]">
      <svg viewBox={`0 0 ${TRACK_W} ${TRACK_H}`} aria-hidden focusable="false" className="h-auto w-[min(400px,78vw)] overflow-visible">
        <path d={`M${TRACK_FROM} ${TRACK_Y}H${TRACK_TO}`} stroke="var(--color-ui-border)" strokeWidth="2" strokeLinecap="round" strokeDasharray="0.1 7" />
        <g fill="none" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round">
          {SIDINGS.map((siding, i) => (
            <path
              key={siding.fork}
              ref={(el) => void (branches.current[i] = el)}
              d={pathOf(sidingPoints(siding))}
              stroke={colour(i)}
              pathLength={1}
              strokeDasharray="1"
              strokeDashoffset="1"
              opacity="0"
            />
          ))}
          <path ref={trunk} d={`M${TRACK_FROM} ${TRACK_Y}H${TRACK_FROM}`} stroke={theme.accent} />
        </g>
        {/* under the stations, as on the start screen's map */}
        <rect ref={train} x="-8" y="-3.5" width="16" height="7" rx="3.5" fill={blendHex(theme.stationRing, theme.accent, 0.6)} opacity="0" />
        <circle cx={TRACK_FROM} cy={TRACK_Y} r="5.5" {...ring} />
        {SIDINGS.map((siding, i) => (
          <g key={siding.fork}>
            <circle ref={(el) => void (forks.current[i] = el)} cx={siding.fork} cy={TRACK_Y} r="5" {...ring} opacity="0" style={own} />
            {siding.merges ? (
              <circle ref={(el) => void (tips.current[i] = el)} cx={siding.end} cy={TRACK_Y} r="5" {...ring} opacity="0" style={own} />
            ) : (
              <circle ref={(el) => void (tips.current[i] = el)} cx={siding.end} cy={TRACK_Y + siding.bend} r="6" fill={colour(i)} opacity="0" style={own} />
            )}
          </g>
        ))}
        <circle ref={end} cx={TRACK_FROM} cy={TRACK_Y} r="6.5" fill={theme.accent} />
      </svg>
      <p role="status" className="max-w-[78vw] truncate text-[13px] text-ui-muted">
        loading {name}…
      </p>
    </div>
  )
}
