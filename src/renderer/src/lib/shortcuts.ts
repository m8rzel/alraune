// Zentrale Kürzel-Tabelle: eine Quelle für Handler (App.tsx), Einstellungen › Tastaturkürzel, Hilfe-Dialog und Menüs.
// Mac: ⌘ = metaKey. Strg-Kombinationen bleiben bewusst frei (Eingabefelder, Terminal).
import { getPref, PREF } from './prefs'
import { IS_MAC } from './platform'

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
  group: 'Allgemein' | 'Navigation' | 'Eingabe' | 'In Menüs und Suche'
  /** true = wirkt auch, wenn das Terminal (xterm) den Fokus hat. Sonst behält das Terminal die Taste. */
  inTerminal: boolean
  /** true = nur Anzeige, der Handler sitzt in der Komponente (Composer, Docs). */
  local?: boolean
}

export const SHORTCUTS: Shortcut[] = [
  { id: 'search', keys: '⌘K', label: 'Suchen und Befehle', group: 'Allgemein', inTerminal: false },
  { id: 'new', keys: '⌘N', label: 'Neu (im Projekt: neuer Thread)', group: 'Allgemein', inTerminal: false },
  { id: 'newProject', keys: '⇧⌘N', label: 'Neues Projekt', group: 'Allgemein', inTerminal: false },
  { id: 'settings', keys: '⌘,', label: 'Einstellungen', group: 'Allgemein', inTerminal: true },
  { id: 'help', keys: '⌘/', label: 'Tastaturkürzel anzeigen', group: 'Allgemein', inTerminal: true },
  { id: 'toggleSidebar', keys: '⌘\\', label: 'Seitenleiste ein-/ausblenden', group: 'Navigation', inTerminal: true },
  { id: 'toggleRight', keys: '⌘.', label: 'Rechtes Panel ein-/ausblenden', group: 'Navigation', inTerminal: true },
  { id: 'navBack', keys: '⌘[', label: 'Zurück', group: 'Navigation', inTerminal: true },
  { id: 'navForward', keys: '⌘]', label: 'Vor', group: 'Navigation', inTerminal: true },
  { id: 'pinnedProject', keys: '⌘1 – ⌘9', label: 'Angepinntes Projekt 1–9 öffnen', group: 'Navigation', inTerminal: true },
  { id: 'escape', keys: 'Esc', label: 'Popover/Dialog schließen, sonst Thread bzw. Kontext schließen', group: 'Navigation', inTerminal: false },
  { id: 'send', keys: 'Enter · ⌘Enter', label: 'Senden (⌘Enter auch in mehrzeiligen Dialogfeldern)', group: 'Eingabe', inTerminal: false, local: true },
  { id: 'newline', keys: '⇧Enter', label: 'Neue Zeile', group: 'Eingabe', inTerminal: false, local: true },
  { id: 'saveDoc', keys: '⌘S', label: 'Doc oder Memory speichern', group: 'Eingabe', inTerminal: false, local: true },
  { id: 'paletteNav', keys: '↑ ↓ · Enter', label: 'In Suche und Menüs auswählen und öffnen', group: 'In Menüs und Suche', inTerminal: false, local: true },
  { id: 'designPlay', keys: '⌘↩', label: 'Design abspielen (ab dem gewählten Board)', group: 'Navigation', inTerminal: false, local: true },
  { id: 'boardNav', keys: '← → ↑ ↓ · Enter', label: 'In Folien, Boards und geöffneten Seiten blättern, Enter öffnet', group: 'Navigation', inTerminal: false, local: true },
  { id: 'menuLetters', keys: 'P · U · R · S · A', label: 'Im Projektmenü: Anheften, Ungelesen, Umbenennen, Einstellungen, Archivieren', group: 'In Menüs und Suche', inTerminal: false, local: true }
]

export const SHORTCUT_GROUPS: Shortcut['group'][] = ['Allgemein', 'Navigation', 'Eingabe', 'In Menüs und Suche']

const BY_ID = new Map(SHORTCUTS.map((s) => [s.id, s]))

/** Anzeige-Text eines Kürzels, z. B. für Menüs und Tooltips. */
export function keysOf(id: ShortcutId, mac: boolean = IS_MAC): string {
  return keyLabel(BY_ID.get(id)?.keys ?? '', mac)
}

/** Windows/Linux: ⌘ heißt dort Strg, ⇧ Umschalt („⇧⌘N“ → „Strg+Umschalt+N“). */
export function keyLabel(keys: string, mac: boolean = IS_MAC): string {
  if (mac) return keys
  return keys.replace(/(⇧)?⌘/g, (_m, shift: string | undefined) => (shift ? 'Strg+Umschalt+' : 'Strg+')).replace(/↩/g, 'Enter')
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
  const e = mac ? ev : { ...ev, metaKey: ev.ctrlKey, ctrlKey: ev.metaKey }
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
