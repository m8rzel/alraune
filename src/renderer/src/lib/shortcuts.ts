// Zentrale Kürzel-Tabelle: eine Quelle für Handler (App.tsx), Einstellungen › Tastaturkürzel, Hilfe-Dialog und Menüs.
// Mac: ⌘ = metaKey. Strg-Kombinationen bleiben bewusst frei (Eingabefelder, Terminal).
import { getPref, PREF } from './prefs'
import { IS_MAC } from './platform'
import { t } from '@shared/i18n'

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
  /** Anzeige, z. B. „⌘K“. */
  keys: string
  label: string
  /** Shown translated; compare with SHORTCUT_GROUPS (also translated) */
  group: string
  /** true = wirkt auch, wenn das Terminal (xterm) den Fokus hat. Sonst behält das Terminal die Taste. */
  inTerminal: boolean
  /** true = nur Anzeige, der Handler sitzt in der Komponente (Composer, Docs). */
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

/** Anzeige-Text eines Kürzels, z. B. für Menüs und Tooltips. */
export function keysOf(id: ShortcutId, mac: boolean = IS_MAC): string {
  return keyLabel(BY_ID.get(id)?.keys ?? '', mac)
}

/** Windows/Linux: ⌘ heißt dort Strg, ⇧ Umschalt („⇧⌘N“ → „Strg+Umschalt+N“). */
export function keyLabel(keys: string, mac: boolean = IS_MAC): string {
  if (mac) return keys
  return keys.replace(/(⇧)?⌘/g, (_m, shift: string | undefined) => (shift ? t('Ctrl+Shift+') : t('Ctrl+'))).replace(/↩/g, 'Enter')
}

/** Anzeige für ⌘1–⌘9 (Index 0–8), sonst undefined. */
export function pinnedKey(i: number, mac: boolean = IS_MAC): string | undefined {
  return i >= 0 && i < 9 ? keyLabel(`⌘${i + 1}`, mac) : undefined
}

/** Tooltip-Text „Label (⌘K)“. */
export function withKeys(label: string, id: ShortcutId): string {
  const k = keysOf(id)
  return k ? `${label} (${k})` : label
}

export interface ShortcutHit {
  id: ShortcutId
  /** Bei pinnedProject: 0–8. */
  index?: number
}

/** Die Felder eines keydown, die zählen (ohne DOM-Typen, damit unter Node testbar). */
export interface KeyLike {
  key: string
  code: string
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
}

/** Ordnet ein keydown einem globalen Kürzel zu. null = nicht unseres. */
export function matchShortcut(ev: KeyLike, mac: boolean = IS_MAC): ShortcutHit | null {
  // Windows/Linux: Strg übernimmt die Rolle von ⌘ (die Windows-Taste gehört dem System)
  // Felder einzeln: bei echten KeyboardEvents liegen sie am Prototyp, { ...ev } ließe key und code weg
  const e: KeyLike = mac ? ev : { key: ev.key, code: ev.code, altKey: ev.altKey, shiftKey: ev.shiftKey, metaKey: ev.ctrlKey, ctrlKey: ev.metaKey }
  if (!e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && e.key === 'Escape') return { id: 'escape' }
  // Nur ⌘ (ohne Strg): Strg-Tasten gehören Eingabefeldern und dem Terminal
  if (!e.metaKey || e.ctrlKey) return null
  // Deutsche Tastatur: „\“ ist ⌥⇧7, „/“ ist ⇧7 – hier zählt das erzeugte Zeichen
  if (e.key === '\\') return { id: 'toggleSidebar' }
  if (e.key === '/') return { id: 'help' }
  // Deutsche Tastatur: „[“ und „]“ sind ⌥5 und ⌥6 – auch hier zählt das Zeichen
  if (e.key === '[' && !e.shiftKey) return { id: 'navBack' }
  if (e.key === ']' && !e.shiftKey) return { id: 'navForward' }
  if (e.altKey) return null
  const k = e.key.toLowerCase()
  if (k === 'k' && !e.shiftKey) return { id: 'search' }
  if (k === 'n') return { id: e.shiftKey ? 'newProject' : 'new' }
  if (e.key === ',') return { id: 'settings' }
  // Bewusst nach Zeichen, nicht nach e.code: auf deutscher Tastatur liegt „Slash“ physisch auf „-“
  if (e.key === '.' && !e.shiftKey) return { id: 'toggleRight' }
  const digit = /^Digit([1-9])$/.exec(e.code)?.[1] ?? (/^[1-9]$/.test(e.key) ? e.key : null)
  if (digit && !e.shiftKey) return { id: 'pinnedProject', index: Number(digit) - 1 }
  return null
}

/** true, wenn der Fokus im Terminal (xterm) liegt. */
export function inTerminal(target: unknown): boolean {
  const el = target as { closest?: (selector: string) => unknown } | null
  return !!el && typeof el.closest === 'function' && !!el.closest('.xterm')
}

/** Reihenfolge der angepinnten Projekte wie in der Seitenleiste (gespeicherte Ordnung, sonst Name). */
export function pinnedOrder(projects: { id: string; name?: string; pinned: boolean; archived: boolean }[]): string[] {
  const order = getPref<string[]>(PREF.projectOrder, [])
  const rank = (id: string) => {
    const i = order.indexOf(id)
    return i === -1 ? Number.MAX_SAFE_INTEGER : i
  }
  return projects
    .filter((p) => p.pinned && !p.archived)
    .sort((a, b) => rank(a.id) - rank(b.id) || (a.name ?? '').localeCompare(b.name ?? ''))
    .map((p) => p.id)
}
