import { useEffect, useRef, type ReactNode } from 'react'
import { laneText, type MetroLine } from './lanePins'
import { ArrowDownIcon, ArrowUpIcon } from './icons'

export interface LaneBarProps {
  /** the selected branch's line, or null: nothing selected, or a line that cannot be moved */
  line: MetroLine | null
  colour: string
  pinned: boolean
  /** how many lines are pinned */
  moved: number
  /** null: no lane that way is free */
  onUp: (() => void) | null
  onDown: (() => void) | null
  onUnpin: () => void
  onUndo: (() => void) | null
  /** null: no line is pinned */
  onReset: (() => void) | null
}

function BarButton({ onClick, label, keys, children }: { onClick: (() => void) | null; label: string; keys?: string; children: ReactNode }) {
  return (
    <button
      type="button"
      // aria-disabled, not disabled: the button keeps keyboard focus when a move reaches the edge
      aria-disabled={onClick === null}
      aria-keyshortcuts={keys}
      aria-label={label}
      title={label}
      onClick={onClick ?? undefined}
      className={`flex h-6 min-w-6 shrink-0 items-center justify-center rounded-md px-1.5 text-ui-text-dim transition-colors ${
        onClick ? 'hover:bg-ui-hover hover:text-ui-text' : 'cursor-default opacity-35'
      }`}
    >
      {children}
    </button>
  )
}

/**
 * Metro map only: moves the selected branch's line up or down a lane and pins it there; undo and
 * reset stay while there is something to undo or reset. The keyboard's way to do what dragging a
 * station does (Alt+Up, Alt+Down and Cmd/Ctrl+Z work from anywhere on the page, see RepoApp).
 */
export default function LaneBar({ line, colour, pinned, moved, onUp, onDown, onUnpin, onUndo, onReset }: LaneBarProps) {
  const barRef = useRef<HTMLDivElement | null>(null)
  // a button that goes away under the keyboard (Unpin, Reset) hands its focus to the first one left
  const hadFocus = useRef(false)
  useEffect(() => {
    if (hadFocus.current && document.activeElement === document.body) barRef.current?.querySelector('button')?.focus()
  }, [pinned, onReset, onUndo, line])
  return (
    <div
      ref={barRef}
      role="toolbar"
      aria-label="Move lines"
      onFocus={() => (hadFocus.current = true)}
      onBlur={(event) => {
        // no relatedTarget and still in the page: the click went elsewhere; a removed button does not blur in React
        if (!event.currentTarget.contains(event.relatedTarget)) hadFocus.current = false
      }}
      className="ui-glass flex max-w-full items-center gap-0.5 rounded-xl border border-ui-border py-1 pl-2.5 pr-1 text-[12px] shadow-soft"
    >
      {line && (
        <>
          <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: colour }} />
          <span className="ml-1.5 mr-1 min-w-0 max-w-[180px] truncate text-ui-text" title={`${line.branch}: ${laneText(line.lane)}`}>
            {line.branch}
          </span>
          <BarButton onClick={onUp} label="Move this line up a lane (Alt+↑), or drag its stations" keys="Alt+ArrowUp">
            <ArrowUpIcon />
          </BarButton>
          <BarButton onClick={onDown} label="Move this line down a lane (Alt+↓), or drag its stations" keys="Alt+ArrowDown">
            <ArrowDownIcon />
          </BarButton>
          {pinned && (
            <BarButton onClick={onUnpin} label="Unpin: put this line back where gitube draws it">
              Unpin
            </BarButton>
          )}
          {(onUndo || onReset) && <span aria-hidden className="mx-1 h-4 w-px shrink-0 bg-ui-border" />}
        </>
      )}
      {!line && moved > 0 && (
        <span className="mr-1 text-ui-muted">
          {moved} line{moved === 1 ? '' : 's'} moved
        </span>
      )}
      {onUndo && (
        <BarButton onClick={onUndo} label="Undo the last line move (Cmd or Ctrl+Z)" keys="Meta+Z Control+Z">
          Undo
        </BarButton>
      )}
      {onReset && (
        <BarButton onClick={onReset} label="Reset: put every moved line back">
          Reset
        </BarButton>
      )}
      <span role="status" className="sr-only">
        {line ? `${line.branch}: ${laneText(line.lane)}${pinned ? ', pinned' : ''}` : ''}
      </span>
    </div>
  )
}
