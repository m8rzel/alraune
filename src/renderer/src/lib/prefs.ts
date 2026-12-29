// Local UI settings (localStorage) with a subscription hook: appearance, sorting, reactions, groups.
import { useSyncExternalStore } from 'react'
import type { ProjectSort } from '@shared/sidebar-order'

const PREFIX = 'leitstand.'
const listeners = new Map<string, Set<() => void>>()
const cache = new Map<string, unknown>()

function read<T>(key: string, fallback: T): T {
  if (cache.has(key)) return cache.get(key) as T
  let v: T = fallback
  try {
    const raw = localStorage.getItem(PREFIX + key)
    if (raw !== null) v = JSON.parse(raw) as T
  } catch {
    v = fallback
  }
  cache.set(key, v)
  return v
}

export function getPref<T>(key: string, fallback: T): T {
  return read(key, fallback)
}

export function setPref<T>(key: string, value: T): void {
  cache.set(key, value)
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(value))
  } catch {
    /* storage full: keep in memory only */
  }
  listeners.get(key)?.forEach((fn) => fn())
}

/** Reads a value and re-renders when it changes (also from other components). */
export function usePref<T>(key: string, fallback: T): [T, (v: T | ((prev: T) => T)) => void] {
  const value = useSyncExternalStore(
    (cb) => {
      let set = listeners.get(key)
      if (!set) listeners.set(key, (set = new Set()))
      set.add(cb)
      return () => set!.delete(cb)
    },
    () => read(key, fallback)
  )
  const update = (v: T | ((prev: T) => T)) => setPref(key, typeof v === 'function' ? (v as (p: T) => T)(read(key, fallback)) : v)
  return [value, update]
}

// ---- named keys ----
export const PREF = {
  theme: 'theme',
  /** Font size of messages, input and documents in px (lib/fontSize.ts). */
  readSize: 'readSize',
  /** Font size of the sidebar in px (lib/fontSize.ts). */
  sidebarSize: 'sidebarSize',
  projectOrder: 'projectOrder',
  /** Project id → chosen symbol (components/project-symbols.ts). */
  projectSymbols: 'projectSymbols',
  projectUnread: 'projectUnread',
  /** Per project: time of the latest unread thread that was already there while the project was open (lib/statusDots.ts). */
  projectSeen: 'projectSeen',
  projectSort: 'projectsSort',
  projectGroupByType: 'projectsGroupByType',
  sidebarGroups: 'sidebarGroups',
  /** Setup on first launch: true = done/skipped, false = show again. */
  onboardingDone: 'onboardingDone',
  /** Library: tab, source, project, type, sorting, grid/list (lib/library.ts LibraryFilters). */
  library: 'library',
  /** Library: entries formerly pinned locally (LibraryRef[]) – now only the source for the one-time migration into the DB. */
  libraryPins: 'libraryPins',
  /** Library: recently opened entries (LibraryRef[], newest first). */
  libraryOpened: 'libraryOpened',
  /** Library: custom folders (LibraryFolder[]); the assignment of entries lives in the DB (components/library/prefs.ts). */
  libraryFolders: 'libraryFolders',
  /** One-time draft for the home page input field (e.g. from "Create something new"). */
  homeDraft: 'homeDraft',
  /** One-time pill for the home page (ID of a tile from "Create something new"). */
  homeDraftTag: 'homeDraftTag',
  /** Replies to selected text: what Enter does – 'add' (add to the message) or 'send' (send now). */
  replyDefault: 'replyDefault',
  /** Width of the sidebar in px (draggable). */
  sidebarWidth: 'sidebarWidth',
  /** Widths of the right panel per view in px; if a value is missing, the default width applies. */
  rightWidths: 'rightWidths'
} as const

export const SIDEBAR_WIDTH = { default: 264, min: 208, max: 440, collapseBelow: 160 } as const

/** Font sizes in px (applied by lib/fontSize.ts); cssVar is the scale styles.css multiplies with. */
export const FONT_SIZES = {
  read: { pref: PREF.readSize, cssVar: '--read-scale', default: 15, min: 12, max: 22 },
  side: { pref: PREF.sidebarSize, cssVar: '--side-scale', default: 14, min: 11, max: 20 }
} as const

export type FontSizeKind = keyof typeof FONT_SIZES

/** Whole px within the allowed range; anything unreadable falls back to the default. */
export function clampFontSize(kind: FontSizeKind, value: unknown): number {
  const f = FONT_SIZES[kind]
  if (typeof value !== 'number' || !Number.isFinite(value)) return f.default
  return Math.min(f.max, Math.max(f.min, Math.round(value)))
}

export type { ProjectSort }
