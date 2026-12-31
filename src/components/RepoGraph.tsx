import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import ForceGraph2D, { type ForceGraphMethods, type LinkObject, type NodeObject } from 'react-force-graph-2d'
import type { Graph, GraphLink, GraphNode, PrMark, ViewMode } from '../types'
import type { ContributorFocus } from '../graph/contributors'
import { clockAt, revealProgress, linkRevealed, type Timeline } from '../graph/timeline'
import { partialPolyline, partialQuad, popScale } from './timelapseDraw'
import type { MetroStationKind as MetroStation } from '../graph/metro'
import { blendHex, type Theme } from '../theme/themes'
import { useAppStore } from '../store/useAppStore'
import {
  FIT_MAX_ZOOM,
  FIT_PAD,
  LABEL_FONT,
  MAX_PINNED_SEARCH_HITS,
  MONO_FONT,
  assignLinkCurvature,
  buildBranchReach,
  buildLinkColours,
  buildNeighbourIndex,
  createTimeForce,
  fitTransform,
  isDimmed,
  linkEndId,
  nodeRadius,
  selectedReach,
  shortSha,
  type LinkColours,
  type TimeForce,
} from './graphUtils'
import { TIP_RING_PX, useLabelPlacer, type LabelLines, type LabelMarks } from './useLabelPlacer'
import { PR_RING_METRO_CUT, drawPrRing, prRingFor } from './prMark'
import { branchQueryText } from './branchQuery'
import { releaseText } from './releases'
import {
  METRO_BADGE_MIN_PX,
  METRO_BEAD_RING_PX,
  METRO_LINE_WIDTH,
  METRO_MIN_LINE_PX,
  METRO_MIN_ZOOM,
  METRO_TWEEN_MS,
  bleachMix,
  bleachStep,
  easeInOutCubic,
  isLinkDimmed,
  metroBadgeFontPx,
  metroCommitGlyph,
  metroFitTransform,
  metroRevealTransform,
  metroRunMarker,
  metroStationRadius,
  strokeRunBars,
  METRO_SCALE,
  type MetroView,
} from './metroView'
import { laneRange, type MetroLine } from './lanePins'

/** Node object as react-force-graph sees it (GraphNode plus runtime x/y and a loose index signature). */
export type RepoGraphNode = NodeObject<GraphNode>
/** Extra fields the canvas attaches to each link once per graph. */
export type RepoGraphLinkFields = Omit<GraphLink, 'source' | 'target'> & {
  source: string | RepoGraphNode
  target: string | RepoGraphNode
  /** '+N' label for collapsed runs, '' otherwise. Precomputed so paint never builds strings. */
  badge: string
  /** Bend for links that share both ends (see assignLinkCurvature); 0 for a lone link. */
  curvature: number
}
export type RepoGraphLink = LinkObject<GraphNode, RepoGraphLinkFields>
type RepoGraphMethods = ForceGraphMethods<NodeObject<GraphNode>, LinkObject<GraphNode, RepoGraphLinkFields>>

export interface RepoGraphProps {
  graph: Graph
  /**
   * branch name -> colour in the active theme. Kept apart from the graph (graph.palette is not
   * read) so a theme switch recolours without rebuilding graphData or touching the layout.
   */
  palette: Record<string, string>
  /** active theme: every canvas colour, the dim alpha and the link alphas */
  theme: Theme
  viewMode: ViewMode
  /** the repo's default branch: its tip label is always placed first */
  defaultBranch: string
  onNodeClick: (id: string) => void
  onBackgroundClick: () => void
  /**
   * Metro mode: the straight layout of this exact graph, scaled to graph units (see useMetroView).
   * null = organic mode (free force physics).
   */
  metro?: MetroView | null
  /** The selected contributor's commits, links and labels to keep lit; null when nobody is selected. */
  focus?: ContributorFocus | null
  /** The time-lapse: only what has appeared by its progress is drawn. null when it is off. */
  timelapse?: RepoGraphTimelapse | null
  /** branch name -> spike level (1..3) for branches far apart from the default one (see graph/cleanup) */
  spikes?: ReadonlyMap<string, number> | null
  /**
   * node id -> the open pull requests of the branches whose tip it is, combined (see graph/pulls):
   * drawn as a ring split into review | checks in place of the tip's own ring. Paint only: the label
   * placer never sees it, so marks arriving or changing never move a label. null for none.
   */
  prMarks?: ReadonlyMap<string, PrMark> | null
  /** Metro map only: dragging a station up or down moves its line to another lane. null: lines stay put. */
  laneDrag?: LaneDrag | null
}

export interface LaneDrag {
  /** the line a station is on, or null when it cannot be moved */
  lineAt: (nodeId: string) => MetroLine | null
  canMove: (line: string, lane: number) => boolean
  move: (line: string, lane: number) => void
}

/** A line being dragged: where it would land, drawn dashed. */
interface DraggedLine extends MetroLine {
  to: number
}

export interface RepoGraphTimelapse {
  /** of exactly the graph passed in */
  timeline: Timeline
  /** 0..1, written by the controls every frame and read by every paint (no React render per frame) */
  progress: RefObject<number>
  /** 'owner/repo', in the corner of the canvas so a recording names its repo */
  title: string
}

interface RepoGraphIndex {
  graphData: { nodes: RepoGraphNode[]; links: RepoGraphLink[] }
  nodeById: Map<string, RepoGraphNode>
  /** node id -> 1-hop neighbour ids */
  neighbours: Map<string, Set<string>>
  /** branch name -> node ids reachable from its tip */
  reach: Map<string, Set<string>>
  /** tip node id -> 'branch-a, branch-b' */
  tipLabel: Map<string, string>
  tipLabelLower: Map<string, string>
  /** nodes that had no position in the previous graph (a metro tween starts them at their target) */
  freshIds: Set<string>
}

/** Colours for one theme and palette; paint reads these, so a theme switch is a redraw, never a rebuild. */
interface RepoGraphColours {
  theme: Theme
  palette: Record<string, string>
  links: LinkColours
}

interface ScaleCache {
  scale: number
  px: number
  shaFont: string
  badgeFont: string
  dash: number[]
}

const NO_DASH: number[] = []
// force-graph treats a string here as a node attribute name, so the mode must be a function.
const NODE_MODE_REPLACE = () => 'replace' as const
const FIT_MS = 400
/** metro mode: a search brings its hits into view once typing has paused this long */
const SEARCH_REVEAL_MS = 300
// time-lapse in metro mode: the camera pans when the advancing edge leaves [MIN, MAX] of the view's
// width, putting it at FOLLOW_AT, in a glide of FOLLOW_MS
const FOLLOW_MIN = 0.1
const FOLLOW_MAX = 0.85
const FOLLOW_AT = 0.55
const FOLLOW_MS = 600
// fit early, once the layout has roughly settled (every tip slower than 1 px per frame after 20
// ticks), instead of after all 200 cooldown ticks; onEngineStop stays as the fallback
const EARLY_FIT_TICKS = 20
const EARLY_FIT_SPEED = 1
const TWO_PI = Math.PI * 2
/** a press on a station becomes a lane drag once it has moved this many px up or down */
const LANE_DRAG_START_PX = 5
// metro mode (its colours and line alphas come from the theme: stationRing, metro*Alpha, derived);
// the run marker bars' sizes live with strokeRunBars in metroView.ts

/**
 * A station's radius for the label placer in graph units: the glyph's, except a plain commit's bead,
 * whose size follows the zoom: half its line's width here, plus METRO_BEAD_RING_PX screen px.
 */
function labelStationRadius(kind: MetroStation | undefined, isTip: boolean): number {
  return kind === 'commit' && !isTip ? METRO_LINE_WIDTH / 2 : metroStationRadius(kind, isTip)
}

/** A '+N' run badge centred on (mx, my) in the theme's badge colours; px = 1 / globalScale. Leaves globalAlpha at 1. */
function drawBadge(
  ctx: CanvasRenderingContext2D,
  text: string,
  mx: number,
  my: number,
  px: number,
  font: string,
  ring: string,
  alpha: number,
  theme: Theme,
): void {
  ctx.font = font
  const w = ctx.measureText(text).width + 8 * px
  const h = 13 * px
  ctx.globalAlpha = alpha
  ctx.beginPath()
  if (typeof ctx.roundRect === 'function') ctx.roundRect(mx - w / 2, my - h / 2, w, h, 3 * px)
  else ctx.rect(mx - w / 2, my - h / 2, w, h)
  ctx.fillStyle = theme.badgeBg
  ctx.fill()
  ctx.strokeStyle = ring
  ctx.lineWidth = px
  ctx.stroke()
  ctx.fillStyle = theme.badgeText
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(text, mx, my + 0.5 * px)
  ctx.globalAlpha = 1
}

/** A live tip's glow on the coral (its polyp): how far past the tip it reaches, in screen px, and how strong it is. */
const POLYP_GLOW_PX = 5
// a release (tagged commit): its station is a capsule, and its name sits in a pill under it (or over
// it), all in screen px
const RELEASE_FONT_PX = 10
const RELEASE_PILL_H_PX = 16
const RELEASE_PAD_PX = 6
const RELEASE_GAP_PX = 4
/** half the height of a release's capsule station, and half its width, in graph units */
const RELEASE_STATION_HALF_H = 6
const RELEASE_STATION_HALF_W = 3.5
const POLYP_GLOW_ALPHA = 0.28

/** Spikes around a diverged tip. */
const SPIKE_COUNT = 9

/** How far a tip's spikes reach beyond its ring, in screen px; 0 for no spikes. */
function spikeLengthPx(level: number): number {
  return level > 0 ? 2.5 + 2.5 * level : 0
}

/**
 * Spikes around a tip far apart from the default branch: SPIKE_COUNT triangles in the branch's
 * colour, based on a circle of radius base (graph units) and reaching spikeLengthPx(level) further.
 */
function drawSpikes(ctx: CanvasRenderingContext2D, x: number, y: number, base: number, level: number, px: number, colour: string): void {
  const reach = base + spikeLengthPx(level) * px
  const half = (Math.PI / SPIKE_COUNT) * 0.55
  ctx.beginPath()
  for (let i = 0; i < SPIKE_COUNT; i++) {
    // turned off the axes so no spike points straight at a label or a lane
    const a = (i / SPIKE_COUNT) * TWO_PI + 0.3
    ctx.moveTo(x + Math.cos(a - half) * base, y + Math.sin(a - half) * base)
    ctx.lineTo(x + Math.cos(a) * reach, y + Math.sin(a) * reach)
    ctx.lineTo(x + Math.cos(a + half) * base, y + Math.sin(a + half) * base)
    ctx.closePath()
  }
  ctx.fillStyle = colour
  ctx.fill()
}

/**
 * The time-lapse caption, drawn on the canvas so recordings carry it: the date the clock has reached
 * and the commits so far (top right), the repo (bottom right), and the progress along the bottom edge.
 */
function drawTimelapseHud(ctx: CanvasRenderingContext2D, timelapse: RepoGraphTimelapse, theme: Theme): void {
  const dpr = typeof window !== 'undefined' && window.devicePixelRatio > 0 ? window.devicePixelRatio : 1
  const W = ctx.canvas.width / dpr
  const H = ctx.canvas.height / dpr
  const progress = Math.min(1, Math.max(0, timelapse.progress.current))
  const { time, commits } = clockAt(timelapse.timeline, progress)
  ctx.save()
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.globalAlpha = 1
  ctx.textAlign = 'right'
  ctx.textBaseline = 'alphabetic'
  ctx.lineJoin = 'round'
  const text = (s: string, x: number, y: number) => {
    ctx.strokeStyle = theme.derived.textHalo
    ctx.lineWidth = 4
    ctx.strokeText(s, x, y)
    ctx.fillText(s, x, y)
  }
  if (Number.isFinite(time)) {
    ctx.font = `600 22px ${LABEL_FONT}`
    ctx.fillStyle = theme.text
    text(new Date(time).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }), W - 18, 38)
  }
  ctx.font = `12px ${LABEL_FONT}`
  ctx.fillStyle = theme.muted
  text(`${commits} commit${commits === 1 ? '' : 's'}`, W - 18, 58)
  ctx.font = `11px ${LABEL_FONT}`
  text(`${timelapse.title} · gitube`, W - 14, H - 14)
  ctx.globalAlpha = 0.85
  ctx.fillStyle = theme.accent
  ctx.fillRect(0, H - 3, W * progress, 3)
  ctx.restore()
}

/** box (x0, y0, x1, y1) overlaps one of the boxes in flat */
function overlapsBox(flat: readonly number[], x0: number, y0: number, x1: number, y1: number): boolean {
  for (let q = 0; q < flat.length; q += 4) {
    if (x0 < flat[q + 2] && x1 > flat[q] && y0 < flat[q + 3] && y1 > flat[q + 1]) return true
  }
  return false
}

/** Adds a box (graph units) to the ones the label placer keeps names off. */
function pushMark(marks: LabelMarks, x0: number, y0: number, x1: number, y1: number): void {
  if (marks.rects.length < 4 * (marks.count + 1)) {
    const grown = new Float32Array(Math.max(64, marks.rects.length * 2))
    grown.set(marks.rects)
    marks.rects = grown
  }
  const q = 4 * marks.count++
  marks.rects[q] = x0
  marks.rects[q + 1] = y0
  marks.rects[q + 2] = x1
  marks.rects[q + 3] = y1
}

export default function RepoGraph({
  graph,
  palette,
  theme,
  viewMode,
  defaultBranch,
  onNodeClick,
  onBackgroundClick,
  metro = null,
  focus = null,
  timelapse = null,
  spikes = null,
  prMarks = null,
  laneDrag = null,
}: RepoGraphProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const fgRef = useRef<RepoGraphMethods | undefined>(undefined)
  const sizeRef = useRef({ width: 0, height: 0 })
  const [size, setSize] = useState({ width: 0, height: 0 })

  // Hover lives in a ref (paint reads it); hoverVersion only exists to hand the paint
  // callbacks a new identity so force-graph schedules a redraw after the engine has stopped.
  const hoverRef = useRef<string | null>(null)
  // A label under the pointer hovers its node too. Kept apart from hoverRef because force-graph
  // reports onNodeHover(null) whenever the pointer is off a node, which would wipe it; a node hit
  // wins over a label hit (hoverRef ?? labelHoverRef).
  const labelHoverRef = useRef<string | null>(null)
  const [hoverVersion, setHoverVersion] = useState(0)

  const fittedRef = useRef(false)
  const tickCountRef = useRef(0)
  const prevNodesRef = useRef<Map<string, RepoGraphNode>>(new Map())
  const timeForceRef = useRef<TimeForce | null>(null)
  const scaleCache = useRef<ScaleCache>({ scale: -1, px: 1, shaFont: '', badgeFont: '', dash: [3, 2] })
  const metroOn = metro !== null
  const metroRef = useRef<MetroView | null>(metro)
  metroRef.current = metro
  /** '+N' run text drawn in this frame (graph units), for the label placer; see paintMetro */
  const markBoxesRef = useRef<LabelMarks>({ rects: new Float32Array(64), count: 0 })
  /** true while nodes tween between layouts: links are drawn straight, and every frame is redrawn */
  const tweenRef = useRef(false)
  const [tweening, setTweening] = useState(false)
  /**
   * While only a line moved by hand tweens: the nodes that hold still, whose routes are drawn as
   * ever. null while the whole layout changes.
   */
  const stillRef = useRef<ReadonlySet<string> | null>(null)
  /** the layout under the pins last drawn: the same one again means only the pins changed */
  const lastBaseRef = useRef<{ base: MetroView['base']; index: RepoGraphIndex } | null>(null)
  const draggedRef = useRef<DraggedLine | null>(null)
  /**
   * The index whose freshIds are used up: by its first metro tween, or at once when it was built in
   * organic mode (the physics places its new nodes, so a later switch to metro tweens them all).
   */
  const lastTweenIndexRef = useRef<RepoGraphIndex | null>(null)
  const wasMetroRef = useRef(metroOn)

  const selectedBranch = useAppStore((s) => s.selectedBranch)
  const search = useAppStore((s) => s.search)
  const inspectorNodeId = useAppStore((s) => s.inspectorNodeId)

  // ---- size to container ----
  useLayoutEffect(() => {
    const el = containerRef.current
    if (!el) return
    const measure = () => {
      const width = Math.max(0, Math.round(el.clientWidth))
      const height = Math.max(0, Math.round(el.clientHeight))
      sizeRef.current.width = width
      sizeRef.current.height = height
      setSize((prev) => (prev.width === width && prev.height === height ? prev : { width, height }))
    }
    measure()
    const observer = new ResizeObserver(() => measure())
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // ---- graph data + per-graph indexes (keyed only on the graph identity) ----
  const index = useMemo<RepoGraphIndex>(() => {
    const previous = prevNodesRef.current
    const freshIds = new Set<string>()
    const nodes: RepoGraphNode[] = graph.nodes.map((n) => {
      const copy: RepoGraphNode = { ...n }
      const old = previous.get(n.id)
      if (old === undefined || old.x === undefined || old.y === undefined) freshIds.add(n.id)
      else {
        // keep the previous layout for nodes that survive a rebuild so toggles do not reshuffle everything
        copy.x = old.x
        copy.y = old.y
        copy.vx = 0
        copy.vy = 0
      }
      return copy
    })
    const curvatures = assignLinkCurvature(graph.links)
    const links: RepoGraphLink[] = graph.links.map((l, i) => ({
      ...l,
      badge: l.collapsedCount > 0 ? `+${l.collapsedCount}` : '',
      curvature: curvatures[i],
    }))
    const nodeById = new Map<string, RepoGraphNode>()
    for (const n of nodes) nodeById.set(n.id, n)

    const tipLabel = new Map<string, string>()
    const tipLabelLower = new Map<string, string>()
    for (const n of nodes) {
      if (n.tips.length > 0) {
        const label = n.tips.join(', ')
        tipLabel.set(n.id, label)
        tipLabelLower.set(n.id, label.toLowerCase())
      }
    }

    return {
      graphData: { nodes, links },
      nodeById,
      neighbours: buildNeighbourIndex(graph.links),
      reach: buildBranchReach(graph.nodes, graph.links),
      tipLabel,
      tipLabelLower,
      freshIds,
    }
  }, [graph])

  /** tagged commits, newest first: their release names are drawn under them on a metro map or coral */
  const releases = useMemo(() => {
    const tagged = graph.nodes.filter((node) => node.tags !== undefined && node.tags.length > 0)
    tagged.sort((a, b) => (a.commit.date < b.commit.date ? 1 : a.commit.date > b.commit.date ? -1 : a.id < b.id ? -1 : 1))
    return tagged.map((node) => ({ id: node.id, text: releaseText(node.tags ?? []) }))
  }, [graph])

  // ---- colours, keyed on the theme and its palette only. The paint callbacks depend on them, so a
  // theme switch hands force-graph new callbacks, which it answers with one redraw: graphData,
  // the simulation and the label placer are untouched. ----
  const colours = useMemo<RepoGraphColours>(() => ({ theme, palette, links: buildLinkColours(palette, theme) }), [theme, palette])
  /**
   * A colour bleached towards the theme's neutral (the coral's quiet arms), in a few steps and
   * remembered per theme, so a frame builds no colour it has built before.
   */
  const bleached = useMemo(() => {
    const made = new Map<string, string>()
    return (colour: string, bleach: number): string => {
      const step = bleachStep(bleach)
      if (step === 0) return colour
      const key = `${colour} ${step}`
      let out = made.get(key)
      if (out === undefined) {
        out = blendHex(theme.fallback, colour, bleachMix(step))
        made.set(key, out)
      }
      return out
    }
  }, [theme])

  useEffect(() => {
    prevNodesRef.current = index.nodeById
    fittedRef.current = false
    tickCountRef.current = 0
    // built in organic mode: the physics places every node, so a later switch to metro tweens them
    // all from where they are (read from the ref: metroOn as a dependency would reset the fit on
    // every toggle). Declared before the metro effect, so it runs first in the same commit.
    if (!metroRef.current) lastTweenIndexRef.current = index
  }, [index])

  const ready = size.width > 0 && size.height > 0

  // ---- forces (organic; metro mode pins every node, see the tween below) ----
  useEffect(() => {
    if (!ready) return
    const fg = fgRef.current
    if (!fg) return
    if (metroOn) {
      wasMetroRef.current = true
      return
    }
    // back from metro: unpin, and fit again once the physics has relaxed the straight map
    if (wasMetroRef.current) {
      wasMetroRef.current = false
      for (const node of index.graphData.nodes) {
        node.fx = undefined
        node.fy = undefined
      }
      fittedRef.current = false
      tickCountRef.current = 0
    }
    // organic spreads time across: older to the left
    if (!timeForceRef.current) timeForceRef.current = createTimeForce(() => sizeRef.current.width, 0.03)
    const charge = fg.d3Force('charge')
    if (charge && typeof charge.strength === 'function') charge.strength(viewMode === 'skeleton' ? -40 : -15)
    const link = fg.d3Force('link')
    if (link && typeof link.distance === 'function') link.distance(30)
    fg.d3Force('time', timeForceRef.current)
    fg.d3ReheatSimulation()
  }, [index, viewMode, ready, metroOn])

  // ---- paint ----
  // null = nothing to isolate: no selection, or the selected branch has no tip in this graph
  // (stale-filtered, or its tipSha is not among the fetched commits). A selected contributor
  // (never set together with a branch) isolates their commits instead; their links come from
  // focus.links (see isLinkDimmed), and the tips of the branches they worked on keep their labels.
  const branchReach = selectedReach(index.reach, selectedBranch)
  const reachSet = focus ? focus.nodes : branchReach
  const litLinks = focus ? focus.links : null
  const labelReach = focus ? focus.labels : branchReach
  // pull request qualifiers (is:pr, checks:failing, ...) filter the branch list only: the canvas
  // matches the free text, which for a plain search is the search exactly as before
  const query = branchQueryText(search).toLowerCase()

  const bumpHover = useCallback(() => setHoverVersion((v) => v + 1), [])

  // labels keep clear of the station glyphs in metro mode, which are not reach-sized
  const labelRadius = useMemo(() => {
    if (metro) return (node: GraphNode) => labelStationRadius(metro.stations.get(node.id), node.isTip)
    return undefined
  }, [metro])
  // spikes: the highest level among the branches whose tip a node is (0 for none)
  const spikeOf = useCallback(
    (node: GraphNode): number => {
      if (!spikes || !node.isTip) return 0
      let level = 0
      for (const tip of node.tips) level = Math.max(level, spikes.get(tip) ?? 0)
      return level
    },
    [spikes],
  )
  // labels keep clear of bead rings in metro mode, and of spikes in every layout
  const labelRing = useMemo(() => {
    const spikePx = (node: GraphNode) => spikeLengthPx(spikeOf(node))
    if (metro) return (node: GraphNode) => (metro.stations.get(node.id) === 'commit' && !node.isTip ? METRO_BEAD_RING_PX : 0) + spikePx(node)
    if (!spikes || spikes.size === 0) return undefined
    // organic: the default tip ring, then the spikes
    return (node: GraphNode) => (node.isTip ? TIP_RING_PX : 0) + spikePx(node)
  }, [metro, spikes, spikeOf])
  // ... and off the station rings (plain commit dots stay coverable) and the lines: the routes as
  // drawn once the tween has ended (during it, links are drawn straight)
  const labelHard = useMemo(() => (metro ? (node: GraphNode) => metro.stations.get(node.id) !== 'commit' : undefined), [metro])
  const labelLines = useMemo<LabelLines | undefined>(
    () =>
      metro && !tweening
        ? { segs: metro.segs, segSrc: metro.segSrc, segTgt: metro.segTgt, halfWidth: METRO_LINE_WIDTH / 2, minHalfPx: METRO_MIN_LINE_PX / 2 }
        : undefined,
    [metro, tweening],
  )
  // ---- time-lapse: how far each node and link has been drawn at timelapse.progress (read per paint) ----
  /** 0 = not there yet, 1 = fully drawn; always 1 with the time-lapse off */
  const nodeRevealed = useCallback(
    (id: string): number => (timelapse ? revealProgress(timelapse.timeline.nodeAt.get(id) ?? 0, timelapse.progress.current) : 1),
    [timelapse],
  )
  const linkShown = useCallback(
    (source: string, target: string): number => (timelapse ? linkRevealed(timelapse.timeline, source, target, timelapse.progress.current) : 1),
    [timelapse],
  )
  const labelHidden = useMemo(() => (timelapse ? (id: string) => nodeRevealed(id) <= 0 : undefined), [timelapse, nodeRevealed])

  const { paintLabels, onPointerMove, onPointerLeave, clickTest, labelsBusy, maxTipSpeed, setDragNode, fitStarted } = useLabelPlacer({
    index,
    defaultBranch,
    reachSet: labelReach,
    query,
    selectedBranch,
    inspectorNodeId,
    hoverRef,
    labelHoverRef,
    onLabelHoverChange: bumpHover,
    theme,
    palette,
    radiusOf: labelRadius,
    ringPxOf: labelRing,
    isHardNode: labelHard,
    lines: labelLines,
    marks: metroOn ? markBoxesRef : undefined,
    halo: metroOn,
    isHidden: labelHidden,
  })

  const syncScale = (globalScale: number): ScaleCache => {
    const c = scaleCache.current
    if (c.scale !== globalScale) {
      c.scale = globalScale
      c.px = 1 / globalScale
      c.shaFont = `${10.5 / globalScale}px ${MONO_FONT}`
      c.badgeFont = `${10 / globalScale}px ${LABEL_FONT}`
      c.dash[0] = 3 / globalScale
      c.dash[1] = 2 / globalScale
    }
    return c
  }

  const paintNode = useCallback(
    (node: RepoGraphNode, ctx: CanvasRenderingContext2D, globalScale: number) => {
      const x = node.x
      const y = node.y
      if (x === undefined || y === undefined) return
      const id = node.id
      // time-lapse: nothing until it has appeared, then a quick pop to full size
      const drawnShare = nodeRevealed(id)
      if (drawnShare <= 0) return
      const pop = drawnShare < 1 ? popScale(drawnShare) : 1
      if (pop !== 1) {
        ctx.save()
        ctx.translate(x, y)
        ctx.scale(pop, pop)
        ctx.translate(-x, -y)
      }
      const c = syncScale(globalScale)
      const px = c.px
      const hovered = hoverRef.current ?? labelHoverRef.current
      const dim = isDimmed(id, hovered, index.neighbours, reachSet)
      const th = colours.theme

      const kind = metro ? metro.stations.get(id) : undefined
      // a plain commit in metro full view is a bead sized to its line and its neighbours
      const bead = metro && kind === 'commit' && !node.isTip ? metroCommitGlyph(px, metro.commitGap.get(id)) : null
      const r = bead ? bead.r : metro ? metroStationRadius(kind, node.isTip) : nodeRadius(node.reach)
      const own = colours.palette[node.owner] ?? th.fallback
      // the coral's quiet arms are bleached, stations and all
      const faded = metro?.bleach?.get(id) ?? 0
      const colour = faded > 0 ? bleached(own, faded) : own
      const fill = node.isRoot && !node.isTip ? th.rootFill : colour
      const isHovered = hovered === id
      const isInspected = inspectorNodeId === id
      const isLabelled = index.tipLabel.has(id)
      const matches = query !== '' && isLabelled && (index.tipLabelLower.get(id) ?? '').includes(query)
      const outer = metro ? r : r + (node.isTip ? 2 : 0)
      const mark = node.isTip && prMarks ? prMarks.get(id) : undefined

      // an appearing node fades in over the first half of its pop
      const alpha = (dim ? th.dimAlpha : 1) * Math.min(1, drawnShare * 2)
      ctx.globalAlpha = alpha

      if (matches) {
        ctx.beginPath()
        ctx.arc(x, y, outer + 7 * px, 0, TWO_PI)
        ctx.fillStyle = th.derived.searchHaloFill
        ctx.fill()
        ctx.strokeStyle = th.derived.searchHaloRing
        ctx.lineWidth = 1 * px
        ctx.stroke()
      }
      if (isInspected || isHovered) {
        ctx.beginPath()
        ctx.arc(x, y, outer + 4.5 * px, 0, TWO_PI)
        ctx.strokeStyle = isInspected ? th.derived.inspectedRing : th.derived.hoverRing
        ctx.lineWidth = 1.2 * px
        ctx.stroke()
      }

      // a tip far apart from the default branch gets spikes, from just outside its ring
      const spike = spikeOf(node)
      if (spike > 0) drawSpikes(ctx, x, y, metro ? r + px : outer + 2.5 * px, spike, px, colour)

      if (metro) {
        // station glyphs: tips in branch colour outlined in the station colour, interchanges as
        // station-colour rings, origins hollow (their dashed stub is drawn with the lines), plain
        // commits as beads (a ring in the line's colour, wider than the line, around a
        // canvas-coloured core), stops as dots. The station colour contrasts hard with the canvas:
        // near-white on the dark themes, the text colour on the light ones.
        const ring = Math.max(1.5, 1.2 * px)
        if (node.isTip && metro.polyps?.has(id)) {
          // a live tip (the coral's polyp): a soft glow in its own colour around it
          ctx.beginPath()
          ctx.arc(x, y, r + POLYP_GLOW_PX * px, 0, TWO_PI)
          ctx.fillStyle = colour
          ctx.globalAlpha = alpha * POLYP_GLOW_ALPHA
          ctx.fill()
          ctx.globalAlpha = alpha
        }
        ctx.beginPath()
        ctx.arc(x, y, r, 0, TWO_PI)
        if (node.isTip) {
          ctx.fillStyle = colour
          ctx.fill()
          if (mark) {
            // an open pull request: its ring in place of the station outline, parted from the disc
            // by a cut in the canvas colour, so a half in the branch's own colour still reads
            ctx.beginPath()
            ctx.arc(x, y, r + PR_RING_METRO_CUT.centrePx * px, 0, TWO_PI)
            ctx.strokeStyle = th.canvas
            ctx.lineWidth = PR_RING_METRO_CUT.widthPx * px
            ctx.stroke()
            const pr = prRingFor('metro', r, px)
            drawPrRing(ctx, x, y, pr.R, pr.w, mark, th, px, th.stationRing)
          } else {
            ctx.strokeStyle = th.stationRing
            ctx.lineWidth = ring
            ctx.stroke()
          }
        } else if (node.tags && kind !== 'interchange' && kind !== 'origin') {
          // a release: a capsule across its line (upright on a metro map's level lines, level on a
          // coral's rising stalk), in the station colour around a core, like a named stop
          const [hw, hh] = metro.wholeFit ? [RELEASE_STATION_HALF_H, RELEASE_STATION_HALF_W] : [RELEASE_STATION_HALF_W, RELEASE_STATION_HALF_H]
          const round = Math.min(hw, hh)
          ctx.beginPath()
          ctx.roundRect(x - hw, y - hh, 2 * hw, 2 * hh, round)
          ctx.fillStyle = th.stationRing
          ctx.fill()
          // the ring thickens with the zoom-out like every station's, but never past half the
          // capsule (roundRect throws on a negative radius)
          const inset = Math.min(Math.max(1.5, 1.2 * px), round / 2)
          ctx.beginPath()
          ctx.roundRect(x - hw + inset, y - hh + inset, 2 * (hw - inset), 2 * (hh - inset), round - inset)
          ctx.fillStyle = th.derived.stationCore
          ctx.fill()
        } else if (kind === 'interchange') {
          ctx.fillStyle = th.stationRing
          ctx.fill()
          ctx.beginPath()
          ctx.arc(x, y, r * 0.5, 0, TWO_PI)
          ctx.fillStyle = th.derived.stationCore
          ctx.fill()
        } else if (kind === 'origin') {
          ctx.fillStyle = th.derived.stationCore
          ctx.fill()
          ctx.strokeStyle = colour
          ctx.lineWidth = ring
          ctx.stroke()
        } else if (bead) {
          ctx.fillStyle = colour
          ctx.fill()
          ctx.beginPath()
          ctx.arc(x, y, bead.core, 0, TWO_PI)
          ctx.fillStyle = th.derived.stationCore
          ctx.fill()
        } else {
          ctx.fillStyle = colour
          ctx.fill()
        }
      } else if (node.isTip) {
        ctx.beginPath()
        ctx.arc(x, y, outer, 0, TWO_PI)
        ctx.fillStyle = fill
        ctx.fill()
        if (mark) {
          // an open pull request: the tip's ring split into review | checks, reaching no further
          const pr = prRingFor('organic', outer, px)
          drawPrRing(ctx, x, y, pr.R, pr.w, mark, th, px, colour)
        } else {
          ctx.beginPath()
          ctx.arc(x, y, outer + 2.5 * px, 0, TWO_PI)
          ctx.strokeStyle = colour
          ctx.lineWidth = 1.5 * px
          ctx.stroke()
        }
      } else if (node.isMerge) {
        ctx.beginPath()
        ctx.arc(x, y, r, 0, TWO_PI)
        ctx.fillStyle = fill
        ctx.fill()
        ctx.beginPath()
        ctx.arc(x, y, r + 2.5 * px, 0, TWO_PI)
        ctx.strokeStyle = colour
        ctx.lineWidth = 0.8 * px
        ctx.stroke()
      } else if (node.isFork) {
        ctx.beginPath()
        ctx.arc(x, y, r, 0, TWO_PI)
        ctx.fillStyle = th.derived.forkNodeFill
        ctx.fill()
        ctx.strokeStyle = node.isRoot ? th.rootRing : colour
        ctx.lineWidth = 1.5 * px
        ctx.stroke()
      } else {
        ctx.beginPath()
        ctx.arc(x, y, r, 0, TWO_PI)
        ctx.fillStyle = fill
        ctx.fill()
      }

      if (node.isRoot && !metro) {
        ctx.setLineDash(c.dash)
        ctx.beginPath()
        ctx.arc(x, y, outer + (node.isTip ? 5 : 2.5) * px, 0, TWO_PI)
        ctx.strokeStyle = th.rootRing
        ctx.lineWidth = 1.2 * px
        ctx.stroke()
        ctx.setLineDash(NO_DASH)
      }

      // Tip names are placed and drawn by the label placer (paintLabels); only SHAs are drawn here.
      if (!isLabelled && (globalScale > 2.5 || isHovered || isInspected)) {
        ctx.font = c.shaFont
        ctx.textAlign = 'left'
        ctx.textBaseline = 'middle'
        ctx.fillStyle = th.muted
        ctx.fillText(shortSha(id), x + r + 5 * px, y)
      }

      ctx.globalAlpha = 1
      if (pop !== 1) ctx.restore()
    },
    // hoverVersion is intentionally a dependency: it forces a new callback identity on hover change.
    // tweening too: the frame after a metro tween must be redrawn with the routes (see paintMetro).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [index, colours, bleached, reachSet, query, inspectorNodeId, hoverVersion, metro, tweening, nodeRevealed, spikeOf, prMarks],
  )

  const paintPointerArea = useCallback(
    (node: RepoGraphNode, colour: string, ctx: CanvasRenderingContext2D, globalScale: number) => {
      const x = node.x
      const y = node.y
      if (x === undefined || y === undefined) return
      // nothing to hover or click before it has been drawn
      if (nodeRevealed(node.id) <= 0) return
      const px = 1 / globalScale
      const body = nodeRadius(node.reach) + (node.isTip ? 2 : 0)
      const outer = metro ? metroStationRadius(metro.stations.get(node.id), node.isTip, px) : body
      ctx.fillStyle = colour
      ctx.beginPath()
      ctx.arc(x, y, outer + (node.isTip ? 3.25 : 1) * px, 0, TWO_PI)
      ctx.fill()
    },
    [metro, nodeRevealed],
  )

  const linkColor = useCallback(
    (link: RepoGraphLink) => {
      const s = linkEndId(link.source)
      const t = linkEndId(link.target)
      const hovered = hoverRef.current ?? labelHoverRef.current
      return isLinkDimmed(s, t, hovered, reachSet, litLinks)
        ? (colours.links.dim.get(link.owner) ?? colours.theme.derived.fallbackLinkDim)
        : (colours.links.full.get(link.owner) ?? colours.theme.derived.fallbackLink)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [colours, reachSet, litLinks, hoverVersion],
  )

  const linkWidth = useCallback((link: RepoGraphLink) => (link.collapsedCount > 0 ? 2 : 1), [])
  const linkCurvature = useCallback((link: RepoGraphLink) => link.curvature, [])
  const linkMode = useCallback((link: RepoGraphLink) => (link.collapsedCount > 0 ? 'after' : undefined), [])

  const paintLink = useCallback(
    (link: RepoGraphLink, ctx: CanvasRenderingContext2D, globalScale: number) => {
      // '+N' badges are screen-sized, so only hide them when zoomed far out and they would pile up.
      if (globalScale < 0.7 || link.collapsedCount <= 0) return
      const s = link.source
      const t = link.target
      if (typeof s !== 'object' || typeof t !== 'object') return
      if (s.x === undefined || s.y === undefined || t.x === undefined || t.y === undefined) return
      const sid = linkEndId(s)
      const tid = linkEndId(t)
      const hovered = hoverRef.current ?? labelHoverRef.current
      const dim = isLinkDimmed(sid, tid, hovered, reachSet, litLinks)

      const c = syncScale(globalScale)
      const px = c.px
      // Put the badge on the drawn curve, not the chord: force-graph's control point is
      // mid + curvature * (dy, -dx), and a quadratic Bezier at t = 0.5 lies halfway between
      // the chord midpoint and that control point. Parallel links then get separate badges.
      let mx = (s.x + t.x) / 2
      let my = (s.y + t.y) / 2
      if (link.curvature !== 0) {
        mx += 0.5 * link.curvature * (t.y - s.y)
        my -= 0.5 * link.curvature * (t.x - s.x)
      }
      const th = colours.theme
      const ring = colours.links.full.get(link.owner) ?? th.derived.fallbackLink
      drawBadge(ctx, link.badge, mx, my, px, c.badgeFont, ring, dim ? th.dimAlpha : 1, th)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [colours, reachSet, litLinks, hoverVersion],
  )

  /**
   * Time-lapse links replace force-graph's own stroke: a link drawing in from the parent towards the
   * child along the same curve (force-graph's __controlPoints, computed just before custom paints),
   * with its '+N' badge once it is whole.
   */
  const paintRevealedLink = useCallback(
    (link: RepoGraphLink, ctx: CanvasRenderingContext2D, globalScale: number) => {
      const s = link.source
      const t = link.target
      if (typeof s !== 'object' || typeof t !== 'object') return
      if (s.x === undefined || s.y === undefined || t.x === undefined || t.y === undefined) return
      const f = linkShown(linkEndId(s), linkEndId(t))
      if (f <= 0) return
      ctx.strokeStyle = linkColor(link)
      ctx.lineWidth = linkWidth(link) / globalScale
      ctx.beginPath()
      ctx.moveTo(t.x, t.y)
      const cp = (link as { __controlPoints?: number[] | null }).__controlPoints
      if (cp && cp.length === 2) {
        const [qx, qy, ex, ey] = partialQuad(t.x, t.y, cp[0], cp[1], s.x, s.y, f)
        ctx.quadraticCurveTo(qx, qy, ex, ey)
      } else {
        ctx.lineTo(t.x + (s.x - t.x) * f, t.y + (s.y - t.y) * f)
      }
      ctx.stroke()
      if (f >= 1) paintLink(link, ctx, globalScale)
    },
    [linkShown, linkColor, linkWidth, paintLink],
  )
  const replaceLinkMode = useCallback(() => 'replace' as const, [])
  // unrevealed links are left out of force-graph's hit canvas too, so they cannot be clicked
  const linkVisible = useMemo(
    () => (timelapse ? (link: RepoGraphLink) => !metroOn && linkShown(linkEndId(link.source), linkEndId(link.target)) > 0 : !metroOn),
    [timelapse, metroOn, linkShown],
  )

  /**
   * Metro mode draws every link itself, before the nodes (onRenderFramePre), so it controls the
   * order: muted and dashed routes first, lane changes next, plain lane runs on top. While the nodes
   * tween, links are drawn straight between their current positions instead of along the routes.
   * Redraws ride on paintNode's identity, which changes with every input read here.
   */
  const paintMetro = useCallback(
    (ctx: CanvasRenderingContext2D, globalScale: number) => {
      markBoxesRef.current.count = 0
      if (!metro) return
      const c = syncScale(globalScale)
      const px = c.px
      const hovered = hoverRef.current ?? labelHoverRef.current
      const width = Math.max(METRO_LINE_WIDTH, METRO_MIN_LINE_PX * px)
      const th = colours.theme
      const palette = colours.palette
      ctx.save()
      ctx.lineJoin = 'round'
      ctx.lineCap = 'round'
      const still = tweenRef.current ? stillRef.current : null
      /** its route waits for the tween: one of its ends is on the move */
      const onTheMove = (source: string, target: string) => still !== null && !(still.has(source) && still.has(target))
      if (tweenRef.current) {
        ctx.lineWidth = width * 0.7
        for (const link of index.graphData.links) {
          const s = typeof link.source === 'object' ? link.source : index.nodeById.get(String(link.source))
          const t = typeof link.target === 'object' ? link.target : index.nodeById.get(String(link.target))
          if (!s || !t || s.x === undefined || s.y === undefined || t.x === undefined || t.y === undefined) continue
          if (still !== null && !onTheMove(String(s.id), String(t.id))) continue
          const f = linkShown(String(s.id), String(t.id))
          if (f <= 0) continue
          const dim = isLinkDimmed(String(s.id), String(t.id), hovered, reachSet, litLinks)
          ctx.globalAlpha = dim ? th.metroDimAlpha : th.metroMutedAlpha
          ctx.strokeStyle = palette[link.owner] ?? th.fallback
          ctx.beginPath()
          ctx.moveTo(t.x, t.y)
          ctx.lineTo(t.x + (s.x - t.x) * f, t.y + (s.y - t.y) * f)
          ctx.stroke()
        }
        if (still === null) {
          ctx.restore()
          return
        }
      }
      // truncated history: a dashed lead-in before each root
      ctx.setLineDash([4, 4])
      ctx.lineWidth = Math.max(1.2, px)
      for (const stub of metro.stubs) {
        const drawnShare = nodeRevealed(stub.nodeId)
        if (drawnShare <= 0 || onTheMove(stub.nodeId, stub.nodeId)) continue
        const dim = (hovered !== null && hovered !== stub.nodeId) || (reachSet !== null && !reachSet.has(stub.nodeId))
        ctx.globalAlpha = (dim ? th.metroDimAlpha : th.metroStubAlpha) * drawnShare
        ctx.strokeStyle = palette[stub.colorBranch] ?? th.fallback
        ctx.beginPath()
        ctx.moveTo(stub.x0, stub.y0)
        ctx.lineTo(stub.x1, stub.y1)
        ctx.stroke()
      }
      ctx.setLineDash(NO_DASH)
      let dashed = false
      for (const r of metro.routes) {
        // the time-lapse draws each route from its parent end (pts run parent to child)
        const f = linkShown(r.source, r.target)
        if (f <= 0 || onTheMove(r.source, r.target)) continue
        const dim = isLinkDimmed(r.source, r.target, hovered, reachSet, litLinks)
        ctx.globalAlpha = dim ? th.metroDimAlpha : r.muted ? th.metroMutedAlpha : th.metroLineAlpha
        ctx.strokeStyle = bleached(palette[r.colorBranch] ?? th.fallback, r.bleach)
        // the coral's taper: a line as thick as the history it carries (1 on a metro map)
        ctx.lineWidth = (r.muted || r.dashed ? width * 0.65 : width) * r.weight
        if (r.dashed !== dashed) {
          dashed = r.dashed
          ctx.setLineDash(dashed ? [Math.max(5, 4 * px), Math.max(4, 3 * px)] : NO_DASH)
        }
        const pts = f >= 1 ? r.pts : partialPolyline(r.pts, f)
        ctx.beginPath()
        ctx.moveTo(pts[0], pts[1])
        for (let k = 2; k < pts.length; k += 2) ctx.lineTo(pts[k], pts[k + 1])
        ctx.stroke()
      }
      ctx.setLineDash(NO_DASH)
      // run markers (hidden commits): a break on the line at every zoom, a canvas-coloured
      // (textHalo) cut across the whole route under two short runMark bars (strokeRunBars), and
      // the '+N' in the spot beside the line the layout kept free, once it is readable
      // (metroRunMarker). The text boxes go to the label placer, which keeps names off them.
      const marks = markBoxesRef.current
      if (metro.badges.length > 0) {
        for (const b of metro.badges) {
          // run markers wait for their route to finish drawing
          if (linkShown(b.source, b.target) < 1 || onTheMove(b.source, b.target)) continue
          ctx.globalAlpha = isLinkDimmed(b.source, b.target, hovered, reachSet, litLinks) ? th.metroDimAlpha : 1
          strokeRunBars(ctx, b, px, width * b.weight, th)
        }
        const fontPx = metroBadgeFontPx(globalScale)
        if (fontPx >= METRO_BADGE_MIN_PX) {
          ctx.font = `${fontPx * px}px ${LABEL_FONT}`
          ctx.textAlign = 'center'
          ctx.textBaseline = 'middle'
          ctx.lineJoin = 'round'
          const halfH = (fontPx / 2 + 1) * px
          for (const b of metro.badges) {
            if (b.textY === null || metroRunMarker(b, globalScale) !== 'badge' || linkShown(b.source, b.target) < 1 || onTheMove(b.source, b.target)) continue
            ctx.globalAlpha = isLinkDimmed(b.source, b.target, hovered, reachSet, litLinks) ? th.dimAlpha : 1
            ctx.strokeStyle = th.derived.textHalo
            ctx.lineWidth = 2.5 * px
            const textX = b.textX ?? b.x
            ctx.strokeText(b.text, textX, b.textY)
            ctx.fillStyle = th.derived.runMark
            ctx.fillText(b.text, textX, b.textY)
            const halfW = ctx.measureText(b.text).width / 2 + px
            pushMark(marks, textX - halfW, b.textY - halfH, textX + halfW, b.textY + halfH)
          }
        }
      }
      // releases: each tagged station's name in a pill under it (else over it), newest first, left
      // out at this zoom where it would cover a station or a newer release's pill. The pills go to
      // the label placer with the run markers, so branch names keep off them.
      if (releases.length > 0) {
        ctx.font = `600 ${RELEASE_FONT_PX * px}px ${MONO_FONT}`
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        const h = RELEASE_PILL_H_PX * px
        const pad = RELEASE_PAD_PX * px
        const clear = 6 + 2 * px
        const placed: number[] = []
        for (const rel of releases) {
          const at = metro.targets.get(rel.id)
          if (!at || nodeRevealed(rel.id) < 1 || onTheMove(rel.id, rel.id)) continue
          const w = ctx.measureText(rel.text).width + 2 * pad
          const r = metroStationRadius(metro.stations.get(rel.id), index.nodeById.get(rel.id)?.isTip ?? false)
          const gap = Math.max(r, RELEASE_STATION_HALF_H) + RELEASE_GAP_PX * px
          // under the station, else over it; on a coral, whose stalk rises, right of it, else left
          const spots = metro.wholeFit
            ? [
                [at.x + gap, at.y - h / 2],
                [at.x - gap - w, at.y - h / 2],
              ]
            : [
                [at.x - w / 2, at.y + gap],
                [at.x - w / 2, at.y - gap - h],
              ]
          let spot: number[] | null = null
          for (const [x0, y0] of spots) {
            if (overlapsBox(placed, x0, y0, x0 + w, y0 + h)) continue
            let covers = false
            for (const [id, p] of metro.targets) {
              if (id !== rel.id && p.x > x0 - clear && p.x < x0 + w + clear && p.y > y0 - clear && p.y < y0 + h + clear) {
                covers = true
                break
              }
            }
            if (covers) continue
            spot = [x0, y0]
            break
          }
          if (spot === null) continue
          const [x0, top] = spot
          placed.push(x0, top, x0 + w, top + h)
          pushMark(marks, x0, top, x0 + w, top + h)
          ctx.globalAlpha = isDimmed(rel.id, hovered, index.neighbours, reachSet) ? th.dimAlpha : 1
          ctx.beginPath()
          ctx.roundRect(x0, top, w, h, h / 2)
          ctx.fillStyle = th.badgeBg
          ctx.fill()
          ctx.strokeStyle = th.accent
          ctx.lineWidth = 1.2 * px
          ctx.stroke()
          ctx.fillStyle = th.text
          ctx.fillText(rel.text, x0 + w / 2, top + h / 2 + 0.5 * px)
        }
      }
      // a line being dragged: where it would go, dashed in its colour
      const dragged = draggedRef.current
      const run = dragged && metro.layout?.segments.find((seg) => seg.kind === 'branch' && seg.branch === dragged.branch)
      if (dragged && run) {
        const y = (dragged.to - metro.origin.y) * METRO_SCALE
        ctx.globalAlpha = 1
        ctx.strokeStyle = palette[dragged.branch] ?? th.fallback
        ctx.lineWidth = width
        ctx.setLineDash([Math.max(6, 6 * px), Math.max(6, 6 * px)])
        ctx.beginPath()
        ctx.moveTo((run.x0 - metro.origin.x) * METRO_SCALE, y)
        ctx.lineTo((run.x1 - metro.origin.x) * METRO_SCALE, y)
        ctx.stroke()
        ctx.setLineDash(NO_DASH)
      }
      ctx.restore()
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [metro, index, colours, bleached, reachSet, litLinks, hoverVersion, linkShown, nodeRevealed, releases],
  )

  // Time-lapse frames paint their own background (the canvas is otherwise transparent over a CSS
  // colour), so a recording of the canvas is not black; metro lines go on top of it.
  const paintPre = useCallback(
    (ctx: CanvasRenderingContext2D, globalScale: number) => {
      if (timelapse) {
        ctx.save()
        ctx.setTransform(1, 0, 0, 1, 0, 0)
        ctx.fillStyle = colours.theme.canvas
        ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height)
        ctx.restore()
      }
      if (metroOn) paintMetro(ctx, globalScale)
    },
    [timelapse, colours, metroOn, paintMetro],
  )

  const paintPost = useCallback(
    (ctx: CanvasRenderingContext2D, globalScale: number) => {
      paintLabels(ctx, globalScale)
      if (timelapse) drawTimelapseHud(ctx, timelapse, colours.theme)
    },
    [paintLabels, timelapse, colours],
  )

  // ---- interaction ----
  const handleHover = useCallback((node: RepoGraphNode | null) => {
    const id = node ? String(node.id) : null
    if (hoverRef.current !== id) {
      hoverRef.current = id
      setHoverVersion((v) => v + 1)
    }
  }, [])
  // force-graph only reports hover changes while the pointer is over the canvas, so leaving it
  // (onto the panel, say) would otherwise keep the last node hovered and the graph dimmed.
  const handlePointerLeave = useCallback(() => {
    onPointerLeave()
    if (labelHoverRef.current !== null) {
      labelHoverRef.current = null
      setHoverVersion((v) => v + 1)
    }
    handleHover(null)
  }, [handleHover, onPointerLeave])

  const handleNodeClick = useCallback(
    (node: RepoGraphNode) => {
      onNodeClick(String(node.id))
    },
    [onNodeClick],
  )

  // A click on a label (or a hover plate) selects its node, and a plate row naming another hidden
  // tip selects that tip; force-graph sees it as background.
  const handleBackgroundClick = useCallback(
    (event?: MouseEvent) => {
      const el = containerRef.current
      if (event && el) {
        const rect = el.getBoundingClientRect()
        const id = clickTest(event.clientX - rect.left, event.clientY - rect.top)
        if (id !== null) {
          onNodeClick(id)
          return
        }
      }
      onBackgroundClick()
    },
    [clickTest, onNodeClick, onBackgroundClick],
  )

  // Links have no click action of their own, so treat a click on one as a background click.
  // Links are on force-graph's hit canvas (linkWidth + linkHoverPrecision), so without this a
  // click on a label crossed by a link never reaches the label hit test.
  const handleLinkClick = useCallback((_link: RepoGraphLink, event: MouseEvent) => handleBackgroundClick(event), [handleBackgroundClick])

  // the dragged node's label rides along on a plate
  const handleNodeDrag = useCallback((node: RepoGraphNode) => setDragNode(String(node.id)), [setDragNode])

  const handleDragEnd = useCallback(
    (node: RepoGraphNode) => {
      // release the node so the layout can settle it again (Obsidian behaviour)
      node.fx = undefined
      node.fy = undefined
      setDragNode(null)
    },
    [setDragNode],
  )

  // ---- metro mode: drag a station up or down to move its line to another lane ----
  // force-graph's own node drag stays off: a press anywhere else must still pan, and a station only
  // ever moves with its line. The press is caught before the canvas sees it, so it does not pan; a
  // press that never moves is still a click. Mouse only: a touch pans, and has the lane bar.
  useEffect(() => {
    const el = containerRef.current
    if (!el || !laneDrag) return
    let stop: (() => void) | null = null
    const onDown = (down: MouseEvent) => {
      const view = metroRef.current
      const fg = fgRef.current
      const canvas = el.querySelector('canvas')
      if (down.button !== 0 || down.ctrlKey || down.target !== canvas || !view?.layout || !fg || tweenRef.current || stop) return
      // the station under the pointer now (a quick press can come before force-graph notes the hover)
      const { left, top } = el.getBoundingClientRect()
      const at = fg.screen2GraphCoords(down.clientX - left, down.clientY - top)
      const px = 1 / fg.zoom()
      let id: string | null = null
      let nearest = Infinity
      for (const node of index.graphData.nodes) {
        const p = view.targets.get(node.id)
        if (!p) continue
        const d = Math.hypot(p.x - at.x, p.y - at.y)
        if (d < nearest && d <= metroStationRadius(view.stations.get(node.id), node.isTip, px) + 3.25 * px) {
          nearest = d
          id = node.id
        }
      }
      const line = id === null ? null : laneDrag.lineAt(id)
      if (!line) return
      const [lo, hi] = laneRange(view.layout, line.branch)
      down.stopPropagation()
      const laneUnder = (event: MouseEvent) => {
        const y = fg.screen2GraphCoords(0, event.clientY - top).y / METRO_SCALE + view.origin.y
        return Math.min(hi, Math.max(lo, Math.round(y)))
      }
      const show = (to: number) => {
        if (draggedRef.current?.to === to) return
        draggedRef.current = { ...line, to }
        bumpHover()
      }
      const onMove = (event: MouseEvent) => {
        if (!draggedRef.current && Math.abs(event.clientY - down.clientY) < LANE_DRAG_START_PX) return
        if (canvas) canvas.style.cursor = 'ns-resize'
        const lane = laneUnder(event)
        // over a lane it cannot take, it stays at the last one it could
        if (lane === line.lane || laneDrag.canMove(line.branch, lane)) show(lane)
        else if (!draggedRef.current) show(line.lane)
      }
      const onUp = () => {
        const dragged = draggedRef.current
        stop?.()
        if (dragged && dragged.to !== line.lane) laneDrag.move(line.branch, dragged.to)
      }
      const onKey = (event: KeyboardEvent) => {
        if (event.key !== 'Escape' || !draggedRef.current) return
        event.stopPropagation()
        stop?.()
      }
      const noSelect = (event: Event) => event.preventDefault()
      stop = () => {
        window.removeEventListener('mousemove', onMove)
        window.removeEventListener('mouseup', onUp)
        window.removeEventListener('keydown', onKey, true)
        window.removeEventListener('selectstart', noSelect)
        window.removeEventListener('blur', cancel)
        if (canvas) canvas.style.cursor = ''
        stop = null
        if (draggedRef.current) {
          draggedRef.current = null
          bumpHover()
        }
      }
      const cancel = () => stop?.()
      window.addEventListener('mousemove', onMove)
      window.addEventListener('mouseup', onUp)
      window.addEventListener('keydown', onKey, true)
      window.addEventListener('selectstart', noSelect)
      window.addEventListener('blur', cancel)
    }
    el.addEventListener('mousedown', onDown, true)
    return () => {
      el.removeEventListener('mousedown', onDown, true)
      stop?.()
    }
  }, [laneDrag, bumpHover, index])

  /**
   * Fit the layout into view once per graph. Hand-rolled instead of zoomToFit so the zoom is
   * capped (a four-node repo should not become four giant discs); see fitTransform. Labels of a
   * freshly loaded repo are held back until the tween ends, so they appear once, in place.
   */
  const runFit = useCallback(() => {
    // metro mode fits the straight map itself when its tween starts
    if (fittedRef.current || metroRef.current) return
    fittedRef.current = true
    const fg = fgRef.current
    const { width, height } = sizeRef.current
    const bbox = fg && width > 0 && height > 0 ? fg.getGraphBbox() : null
    if (!fg || !bbox) {
      fitStarted(0)
      return
    }
    const { k, cx, cy } = fitTransform(bbox, { width, height }, FIT_PAD, FIT_MAX_ZOOM)
    fg.centerAt(cx, cy, FIT_MS)
    fg.zoom(k, FIT_MS)
    fitStarted(FIT_MS)
  }, [fitStarted])

  const handleEngineTick = useCallback(() => {
    tickCountRef.current += 1
    if (!fittedRef.current && tickCountRef.current > EARLY_FIT_TICKS && maxTipSpeed() < EARLY_FIT_SPEED) runFit()
  }, [maxTipSpeed, runFit])

  const handleEngineStop = useCallback(() => runFit(), [runFit])

  // ---- metro mode: pin every node to its station, tweening from where it is now ----
  useEffect(() => {
    if (!ready || !metro) return
    const fg = fgRef.current
    const nodes = index.graphData.nodes
    const n = nodes.length
    // a node new to a graph built in metro mode (a branch just shown, a fresh repo) starts at its
    // station; one the physics placed (an index built in organic mode) tweens from there
    const firstForIndex = lastTweenIndexRef.current !== index
    lastTweenIndexRef.current = index
    const sx = new Float64Array(n)
    const sy = new Float64Array(n)
    const tx = new Float64Array(n)
    const ty = new Float64Array(n)
    let moving = false
    for (let i = 0; i < n; i++) {
      const node = nodes[i]
      const target = metro.targets.get(node.id)
      const fresh = (firstForIndex && index.freshIds.has(node.id)) || node.x === undefined || node.y === undefined
      tx[i] = target ? target.x : (node.x ?? 0)
      ty[i] = target ? target.y : (node.y ?? 0)
      sx[i] = fresh ? tx[i] : (node.x as number)
      sy[i] = fresh ? ty[i] : (node.y as number)
      if (Math.abs(sx[i] - tx[i]) > 0.01 || Math.abs(sy[i] - ty[i]) > 0.01) moving = true
    }

    // only lines moved by hand changed: the camera and every other line hold still
    const last = lastBaseRef.current
    const laneMove = metro.base !== undefined && last !== null && last.base === metro.base && last.index === index && fittedRef.current
    lastBaseRef.current = { base: metro.base, index }
    if (laneMove) {
      const still = new Set<string>()
      for (let i = 0; i < n; i++) if (sx[i] === tx[i] && sy[i] === ty[i]) still.add(nodes[i].id)
      stillRef.current = still
    } else stillRef.current = null

    // camera: fit the straight map now, so it and the nodes arrive together
    const { width, height } = sizeRef.current
    if (laneMove) {
      // unless the selected branch's tip has left the view
      const selected = useAppStore.getState().selectedBranch
      const tip = selected === null ? undefined : nodes.find((node) => node.tips.includes(selected))
      const at = tip && metro.targets.get(tip.id)
      if (fg && at && moving) {
        const centre = fg.centerAt()
        const t = metroRevealTransform([at], [], { k: fg.zoom(), cx: centre.x, cy: centre.y }, sizeRef.current, FIT_PAD, METRO_MIN_ZOOM)
        if (t) fg.centerAt(t.cx, t.cy, FIT_MS)
      }
    } else if (fg && width > 0 && height > 0 && metro.targets.size > 0) {
      // a coral is framed whole; a metro map keeps its lanes readable and shows its newest end
      const { k, cx, cy } = metroFitTransform(metro.bbox, { width, height }, FIT_PAD, FIT_MAX_ZOOM, metro.wholeFit ? 0 : METRO_MIN_ZOOM)
      fg.centerAt(cx, cy, FIT_MS)
      fg.zoom(k, FIT_MS)
    }
    fittedRef.current = true
    if (!laneMove) fitStarted(Math.max(FIT_MS, moving ? METRO_TWEEN_MS : 0))

    const duration = moving ? METRO_TWEEN_MS : 0
    const t0 = performance.now()
    let raf = 0
    const step = () => {
      const elapsed = performance.now() - t0
      const u = duration > 0 ? easeInOutCubic(elapsed / duration) : 1
      for (let i = 0; i < n; i++) {
        const node = nodes[i]
        const x = sx[i] + (tx[i] - sx[i]) * u
        const y = sy[i] + (ty[i] - sy[i]) * u
        node.x = x
        node.y = y
        node.fx = x
        node.fy = y
        node.vx = 0
        node.vy = 0
      }
      if (elapsed < duration) raf = requestAnimationFrame(step)
      else if (tweenRef.current) {
        tweenRef.current = false
        setTweening(false)
      }
    }
    if (duration > 0) {
      tweenRef.current = true
      setTweening(true)
    }
    step()
    return () => {
      cancelAnimationFrame(raf)
      if (tweenRef.current) {
        tweenRef.current = false
        setTweening(false)
      }
    }
  }, [index, metro, ready, fitStarted])

  // ---- time-lapse in metro mode: the camera keeps up with the advancing edge ----
  // A long map opens at a readable zoom with its old lines off-screen, which is exactly where a
  // time-lapse starts. The camera holds still and glides in steps: when the newest part leaves the
  // middle stretch of the view, it pans to put it just past the centre, never past either end of
  // the map (the zoom is left alone). Holding still matters: labels only appear while the camera rests.
  useEffect(() => {
    // a layout framed whole (the coral) is all in view already
    if (!timelapse || !metro || metro.wholeFit || !ready) return
    let raf = 0
    let busyUntil = 0
    let first = true
    const follow = (now: number) => {
      raf = requestAnimationFrame(follow)
      const fg = fgRef.current
      if (!fg || tweenRef.current || now < busyUntil) return
      let front = -Infinity
      for (const node of index.graphData.nodes) {
        if (nodeRevealed(node.id) <= 0) continue
        const t = metro.targets.get(node.id)
        if (t && t.x > front) front = t.x
      }
      if (!Number.isFinite(front)) return
      const k = fg.zoom()
      const viewW = sizeRef.current.width / k
      const at = fg.centerAt()
      const across = (front - (at.x - viewW / 2)) / viewW
      if (!first && across > FOLLOW_MIN && across < FOLLOW_MAX) return
      const [x0, x1] = metro.bbox.x
      const pad = FIT_PAD.left / k
      const lo = x0 - pad + viewW / 2
      const hi = x1 + pad - viewW / 2
      const goal = lo >= hi ? (x0 + x1) / 2 : Math.min(hi, Math.max(lo, front - (FOLLOW_AT - 0.5) * viewW))
      if (Math.abs(goal - at.x) * k < 2) return
      const ms = first ? 0 : FOLLOW_MS
      first = false
      fg.centerAt(goal, at.y, ms)
      busyUntil = now + ms + 60
    }
    raf = requestAnimationFrame(follow)
    return () => cancelAnimationFrame(raf)
  }, [timelapse, metro, ready, index, nodeRevealed])

  // ---- metro mode: bring a selected branch or contributor, or the search hits, into view ----
  // A long map opens right-aligned at a readable zoom, so its older lines start off-screen; a
  // selection or a search there would only dim or halo things nobody can see. Runs on selection and
  // search changes only, so it never fights the layout fit above; a search waits for typing to pause
  // and moves only for as many hits as get pinned labels.
  useEffect(() => {
    const selected = selectedBranch !== null || focus !== null
    if (!ready || !metroRef.current || (!selected && query === '')) return
    const reveal = () => {
      const fg = fgRef.current
      const m = metroRef.current
      if (!fg || !m || tweenRef.current) return
      // the stations' final positions, not where a tween has them now
      const primary: { x: number; y: number }[] = []
      const context: { x: number; y: number }[] = []
      if (selectedBranch !== null) {
        for (const node of index.graphData.nodes) {
          const t = m.targets.get(node.id)
          if (!t) continue
          if (node.tips.includes(selectedBranch)) primary.push(t)
          else if (node.owner === selectedBranch) context.push(t)
        }
      } else if (focus !== null) {
        // their newest shown commit for sure, the rest while the zoom allows
        let newest: { x: number; y: number } | null = null
        let newestDate = ''
        for (const node of index.graphData.nodes) {
          const t = focus.nodes.has(node.id) ? m.targets.get(node.id) : undefined
          if (!t) continue
          context.push(t)
          if (newest === null || node.commit.date > newestDate) {
            newest = t
            newestDate = node.commit.date
          }
        }
        if (newest === null) return
        primary.push(newest)
      } else {
        for (const [id, label] of index.tipLabelLower) {
          const t = label.includes(query) ? m.targets.get(id) : undefined
          if (t) primary.push(t)
        }
        if (primary.length > MAX_PINNED_SEARCH_HITS) return
      }
      const centre = fg.centerAt()
      const t = metroRevealTransform(primary, context, { k: fg.zoom(), cx: centre.x, cy: centre.y }, sizeRef.current, FIT_PAD, METRO_MIN_ZOOM)
      if (!t) return
      fg.centerAt(t.cx, t.cy, FIT_MS)
      fg.zoom(t.k, FIT_MS)
    }
    if (selected) {
      reveal()
      return
    }
    const timer = setTimeout(reveal, SEARCH_REVEAL_MS)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedBranch, focus, query])

  return (
    <div ref={containerRef} className="h-full w-full" onPointerLeave={handlePointerLeave} onPointerMove={onPointerMove}>
      {ready && (
        <ForceGraph2D<GraphNode, RepoGraphLinkFields>
          ref={fgRef}
          width={size.width}
          height={size.height}
          graphData={index.graphData}
          backgroundColor={theme.canvas}
          nodeId="id"
          nodeCanvasObjectMode={NODE_MODE_REPLACE}
          nodeCanvasObject={paintNode}
          nodePointerAreaPaint={paintPointerArea}
          linkVisibility={linkVisible}
          linkColor={linkColor}
          linkWidth={linkWidth}
          linkCurvature={linkCurvature}
          linkDirectionalArrowLength={0}
          linkCanvasObjectMode={timelapse ? replaceLinkMode : linkMode}
          linkCanvasObject={timelapse ? paintRevealedLink : paintLink}
          cooldownTicks={metroOn ? 0 : 200}
          onNodeHover={handleHover}
          onNodeClick={handleNodeClick}
          onBackgroundClick={handleBackgroundClick}
          onLinkClick={handleLinkClick}
          onNodeDrag={handleNodeDrag}
          onNodeDragEnd={handleDragEnd}
          onEngineTick={handleEngineTick}
          onEngineStop={handleEngineStop}
          onRenderFramePre={metroOn || timelapse ? paintPre : undefined}
          onRenderFramePost={paintPost}
          autoPauseRedraw={!labelsBusy && !tweening && !timelapse}
          enableNodeDrag={!metroOn}
        />
      )}
    </div>
  )
}
