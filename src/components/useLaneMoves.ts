import { useCallback, useEffect, useMemo } from 'react'
import type { MetroLayoutFn } from './useMetroView'
import type { MetroView } from './metroView'
import { pinnedOptionsFor } from './metroView'
import type { LaneDrag } from './RepoGraph'
import type { LaneBarProps } from './LaneBar'
import { lineOfBranch, lineOfNode, pinLane, stepLane, type LayoutWithPins } from './lanePins'
import { pinsOf, useLanePins } from '../store/useLanePins'
import type { Graph, RepoData, ViewMode } from '../types'

export interface LaneMovesInput {
  /** pinKey of the repo on show */
  repo: string | null
  /** a metro map is on show and may be rearranged (not coral, organic or a time-lapse) */
  enabled: boolean
  graph: Graph | null
  data: RepoData | null
  viewMode: ViewMode
  metro: MetroView | null
  metroLayout: MetroLayoutFn | null
  selectedBranch: string | null
  palette: Readonly<Record<string, string>>
  /** colour for a branch the palette does not have */
  fallback: string
}

function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || target.matches('input, textarea, select'))
}

/** Moving lines by hand on the metro map: what the canvas needs for dragging, and the lane bar's props (null: no bar). */
export function useLaneMoves(input: LaneMovesInput): { drag: LaneDrag | null; bar: LaneBarProps | null } {
  const { repo, enabled, graph, data, viewMode, metro, metroLayout, selectedBranch, palette, fallback } = input
  const { pins, past } = useLanePins((s) => pinsOf(s, repo))
  const { setPins, unpin, reset, undo } = useLanePins.getState()
  const layout = metro?.layout
  const base = metro?.base
  const on = enabled && repo !== null && layout !== undefined && base !== undefined

  const layoutWith = useMemo<LayoutWithPins | null>(
    () => (on && graph && data && metroLayout ? (next) => metroLayout(graph, data, pinnedOptionsFor(viewMode, base, next)) : null),
    [on, graph, data, metroLayout, viewMode, base],
  )

  const drag = useMemo<LaneDrag | null>(() => {
    if (!layoutWith || !layout || !graph || repo === null) return null
    const nodes = new Map(graph.nodes.map((node) => [node.id, node]))
    return {
      lineAt: (id) => {
        const node = nodes.get(id)
        return node ? lineOfNode(layout, node) : null
      },
      canMove: (line, lane) => pinLane(layout, pins, line, lane, layoutWith) !== null,
      move: (line, lane) => {
        const next = pinLane(layout, pins, line, lane, layoutWith)
        if (next) setPins(repo, next)
      },
    }
  }, [layoutWith, layout, graph, repo, pins, setPins])

  const line = useMemo(
    () => (layoutWith && layout && graph && selectedBranch !== null ? lineOfBranch(layout, graph.nodes, selectedBranch) : null),
    [layoutWith, layout, graph, selectedBranch],
  )
  const steps = useMemo(() => {
    if (!layoutWith || !layout || !line) return { up: null, down: null }
    return { up: stepLane(layout, pins, line.branch, -1, layoutWith), down: stepLane(layout, pins, line.branch, 1, layoutWith) }
  }, [layoutWith, layout, line, pins])

  const goUp = useCallback(() => {
    if (repo !== null && steps.up) setPins(repo, steps.up)
  }, [repo, steps, setPins])
  const goDown = useCallback(() => {
    if (repo !== null && steps.down) setPins(repo, steps.down)
  }, [repo, steps, setPins])
  const goBack = useCallback(() => {
    if (repo !== null) undo(repo)
  }, [repo, undo])

  // Alt+Up / Alt+Down move the selected line, Cmd/Ctrl+Z undoes; never while typing in a field
  const canUndo = past.length > 0
  const hasLine = line !== null
  useEffect(() => {
    if (!on || (!hasLine && !canUndo)) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isTyping(event.target)) return
      const { key, altKey, shiftKey } = event
      const command = event.metaKey || event.ctrlKey
      if (hasLine && altKey && !command && !shiftKey && (key === 'ArrowUp' || key === 'ArrowDown')) {
        event.preventDefault()
        if (key === 'ArrowUp') goUp()
        else goDown()
      } else if (canUndo && command && !altKey && !shiftKey && key.toLowerCase() === 'z') {
        event.preventDefault()
        goBack()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [on, hasLine, canUndo, goUp, goDown, goBack])

  const bar: LaneBarProps | null =
    on && (line !== null || pins.size > 0 || canUndo)
      ? {
          line,
          colour: (line && palette[line.branch]) || fallback,
          pinned: line !== null && pins.has(line.branch),
          moved: pins.size,
          onUp: steps.up ? goUp : null,
          onDown: steps.down ? goDown : null,
          onUnpin: () => line && unpin(repo, line.branch),
          onUndo: canUndo ? goBack : null,
          onReset: pins.size > 0 ? () => reset(repo) : null,
        }
      : null
  return { drag, bar }
}
