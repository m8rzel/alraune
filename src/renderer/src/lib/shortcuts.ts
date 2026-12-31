// Central shortcut table: one source for handlers (App.tsx), Settings › Keyboard shortcuts, help dialog and menus.
// Mac: ⌘ = metaKey. Ctrl combinations are deliberately left free (input fields, terminal).
import { getPref, PREF } from './prefs'
import { IS_MAC } from './platform'
import { t } from '@shared/i18n'
import type { PeerProject } from '@shared/api/peers'
import type { Project } from '@shared/types'
import { sortPinned } from '@shared/sidebar-order'

export type ShortcutId =
  | 'search'
  | 'new'
  | 'newProject'
  | 'settings'
  | 'help'
  | 'toggleSidebar'
  | 'toggleRight'
  | 'navBack'
  | 'navForward'
  | 'pinnedProject'
  | 'escape'
  | 'send'
  | 'newline'
  | 'saveDoc'
  | 'paletteNav'
  | 'menuLetters'
  | 'boardNav'
  | 'designPlay'

export interface Shortcut {
  id: ShortcutId
  /** Display, e.g. "⌘K". */
  keys: string
  label: string
  /** Shown translated; compare with SHORTCUT_GROUPS (also translated) */
  group: string
  /** true = also works when the terminal (xterm) has focus. Otherwise the terminal keeps the key. */
  inTerminal: boolean
  /** true = display only, the handler lives in the component (Composer, Docs). */
  local?: boolean
}

// English source; label and group are translated on every read (getters), never at import time.
const TABLE: Shortcut[] = [
  { id: 'search', keys: '⌘K', label: 'Search and commands', group: 'General', inTerminal: false },
  { id: 'new', keys: '⌘N', label: 'New (in a project: new thread)', group: 'General', inTerminal: false },
  { id: 'newProject', keys: '⇧⌘N', label: 'New project', group: 'General', inTerminal: false },
  { id: 'settings', keys: '⌘,', label: 'Settings', group: 'General', inTerminal: true },
  { id: 'help', keys: '⌘/', label: 'Show keyboard shortcuts', group: 'General', inTerminal: true },
  { id: 'toggleSidebar', keys: '⌘\\', label: 'Show/hide sidebar', group: 'Navigation', inTerminal: true },
  { id: 'toggleRight', keys: '⌘.', label: 'Show/hide right panel', group: 'Navigation', inTerminal: true },
  { id: 'navBack', keys: '⌘[', label: 'Back', group: 'Navigation', inTerminal: true },
  { id: 'navForward', keys: '⌘]', label: 'Forward', group: 'Navigation', inTerminal: true },
  { id: 'pinnedProject', keys: '⌘1 – ⌘9', label: 'Open pinned project 1–9', group: 'Navigation', inTerminal: true },
  { id: 'escape', keys: 'Esc', label: 'Close popover/dialog, otherwise close thread or context', group: 'Navigation', inTerminal: false },
  { id: 'send', keys: 'Enter · ⌘Enter', label: 'Send (⌘Enter also in multi-line dialog fields)', group: 'Input', inTerminal: false, local: true },
  { id: 'newline', keys: '⇧Enter', label: 'New line', group: 'Input', inTerminal: false, local: true },
  { id: 'saveDoc', keys: '⌘S', label: 'Save doc or memory', group: 'Input', inTerminal: false, local: true },
  { id: 'paletteNav', keys: '↑ ↓ · Enter', label: 'Select and open in search and menus', group: 'In menus and search', inTerminal: false, local: true },
  { id: 'designPlay', keys: '⌘↩', label: 'Play design (from the selected board)', group: 'Navigation', inTerminal: false, local: true },
  { id: 'boardNav', keys: '← → ↑ ↓ · Enter', label: 'Page through slides, boards and open pages, Enter opens', group: 'Navigation', inTerminal: false, local: true },
  { id: 'menuLetters', keys: 'P · U · R · S · A', label: 'In the project menu: Pin, Unread, Rename, Settings, Archive', group: 'In menus and search', inTerminal: false, local: true }
]

export const SHORTCUTS: Shortcut[] = TABLE.map((s) => ({
  ...s,
  get label() {
    return t(s.label)
  },
  get group() {
    return t(s.group)
  }
}))

/** Groups in display order; each entry is translated when read. */
export const SHORTCUT_GROUPS: string[] = ['General', 'Navigation', 'Input', 'In menus and search'].reduce<string[]>((out, g, i) => Object.defineProperty(out, i, { get: () => t(g), enumerable: true }), [])

const BY_ID = new Map(SHORTCUTS.map((s) => [s.id, s]))

/** Display text of a shortcut, e.g. for menus and tooltips. */
export function keysOf(id: ShortcutId, mac: boolean = IS_MAC): string {
  return keyLabel(BY_ID.get(id)?.keys ?? '', mac)
}

/** Windows/Linux: ⌘ is called Ctrl there, ⇧ Shift ("⇧⌘N" → "Ctrl+Shift+N"). */
export function keyLabel(keys: string, mac: boolean = IS_MAC): string {
  if (mac) return keys
  return keys.replace(/(⇧)?⌘/g, (_m, shift: string | undefined) => (shift ? t('Ctrl+Shift+') : t('Ctrl+'))).replace(/↩/g, 'Enter')
}

/** Display for ⌘1–⌘9 (index 0–8), otherwise undefined. */
export function pinnedKey(i: number, mac: boolean = IS_MAC): string | undefined {
  return i >= 0 && i < 9 ? keyLabel(`⌘${i + 1}`, mac) : undefined
}

/** Tooltip text "Label (⌘K)". */
export function withKeys(label: string, id: ShortcutId): string {
  const k = keysOf(id)
  return k ? `${label} (${k})` : label
}

export interface ShortcutHit {
  id: ShortcutId
  /** With pinnedProject: 0–8. */
  index?: number
}

/** The fields of a keydown that matter (without DOM types so it's testable under Node). */
export interface KeyLike {
  key: string
  code: string
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
}

/** Maps a keydown to a global shortcut. null = not ours. */
export function matchShortcut(ev: KeyLike, mac: boolean = IS_MAC): ShortcutHit | null {
  // Windows/Linux: Ctrl takes over the role of ⌘ (the Windows key belongs to the system)
  // Fields individually: on real KeyboardEvents they live on the prototype, { ...ev } would drop key and code
  const e: KeyLike = mac ? ev : { key: ev.key, code: ev.code, altKey: ev.altKey, shiftKey: ev.shiftKey, metaKey: ev.ctrlKey, ctrlKey: ev.metaKey }
  if (!e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && e.key === 'Escape') return { id: 'escape' }
  // Only ⌘ (without Ctrl): Ctrl keys belong to input fields and the terminal
  if (!e.metaKey || e.ctrlKey) return null
  // German keyboard: "\" is ⌥⇧7, "/" is ⇧7 – what counts here is the produced character
  if (e.key === '\\') return { id: 'toggleSidebar' }
  if (e.key === '/') return { id: 'help' }
  // German keyboard: "[" and "]" are ⌥5 and ⌥6 – here too the character counts
  if (e.key === '[' && !e.shiftKey) return { id: 'navBack' }
  if (e.key === ']' && !e.shiftKey) return { id: 'navForward' }
  if (e.altKey) return null
  const k = e.key.toLowerCase()
  if (k === 'k' && !e.shiftKey) return { id: 'search' }
  if (k === 'n') return { id: e.shiftKey ? 'newProject' : 'new' }
  if (e.key === ',') return { id: 'settings' }
  // Deliberately by character, not by e.code: on a German keyboard "Slash" sits physically on "-"
  if (e.key === '.' && !e.shiftKey) return { id: 'toggleRight' }
  const digit = /^Digit([1-9])$/.exec(e.code)?.[1] ?? (/^[1-9]$/.test(e.key) ? e.key : null)
  if (digit && !e.shiftKey) return { id: 'pinnedProject', index: Number(digit) - 1 }
  return null
}

/** true if the focus is in the terminal (xterm). */
export function inTerminal(target: unknown): boolean {
  const el = target as { closest?: (selector: string) => unknown } | null
  return !!el && typeof el.closest === 'function' && !!el.closest('.xterm')
}

/**
 * Projects that can stand under "Pinned": the own ones and those of other computers pinned here. One handed off from here is in both
 * lists and counts once, with the pin of its own row; as long as it is reachable it is shown as it runs over there.
 */
export function pinnable(projects: Project[], peerProjects: PeerProject[]): Project[] {
  const there = new Map(peerProjects.map((p) => [p.id, p]))
  const own = projects.filter((p) => !p.archived)
  const ids = new Set(own.map((p) => p.id))
  return [...own.map((p) => (there.has(p.id) ? { ...there.get(p.id)!, pinned: p.pinned } : p)), ...peerProjects.filter((p) => p.pinned && !ids.has(p.id))]
}

/** Order of the pinned projects as in the sidebar (stored order, otherwise name). */
export function pinnedOrder(projects: { id: string; name?: string; pinned: boolean; archived: boolean }[]): string[] {
  return sortPinned(projects, getPref<string[]>(PREF.projectOrder, [])).map((p) => p.id)
}
