import { create } from 'zustand'
import { NO_PINS, type LanePins } from '../components/lanePins'

/**
 * Lines the visitor moved by hand on the metro map, per repo, with the steps to undo. In memory
 * only: they last until the page is reloaded, so a fresh visit always draws a repo the same way
 * (and no branch name is stored).
 */
export interface RepoPins {
  pins: LanePins
  /** the pins before each change, oldest first */
  past: readonly LanePins[]
}

const NONE: RepoPins = { pins: NO_PINS, past: [] }
const MAX_UNDO = 100

export interface LanePinStore {
  byRepo: ReadonlyMap<string, RepoPins>
  /** Replaces a repo's pins as one undoable change. */
  setPins: (repo: string, pins: LanePins) => void
  unpin: (repo: string, line: string) => void
  /** Drops every pin; undoable like any other change. */
  reset: (repo: string) => void
  undo: (repo: string) => void
}

/** GitHub names are case-insensitive. */
export function pinKey(owner: string, repo: string): string {
  return `${owner}/${repo}`.toLowerCase()
}

export function pinsOf(state: Pick<LanePinStore, 'byRepo'>, repo: string | null): RepoPins {
  return (repo !== null && state.byRepo.get(repo)) || NONE
}

function samePins(a: LanePins, b: LanePins): boolean {
  if (a.size !== b.size) return false
  const other = [...b]
  return [...a].every(([line, lane], i) => other[i][0] === line && other[i][1] === lane)
}

export const useLanePins = create<LanePinStore>()((set, get) => ({
  byRepo: new Map(),
  setPins: (repo, pins) =>
    set((s) => {
      const now = pinsOf(s, repo)
      if (samePins(now.pins, pins)) return s
      return { byRepo: new Map(s.byRepo).set(repo, { pins, past: [...now.past, now.pins].slice(-MAX_UNDO) }) }
    }),
  unpin: (repo, line) => {
    const next = new Map(pinsOf(get(), repo).pins)
    if (next.delete(line)) get().setPins(repo, next)
  },
  reset: (repo) => get().setPins(repo, NO_PINS),
  undo: (repo) =>
    set((s) => {
      const { past } = pinsOf(s, repo)
      if (past.length === 0) return s
      return { byRepo: new Map(s.byRepo).set(repo, { pins: past[past.length - 1], past: past.slice(0, -1) }) }
    }),
}))
