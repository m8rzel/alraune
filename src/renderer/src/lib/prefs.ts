// Lokale Oberflächen-Einstellungen (localStorage) mit Abo-Hook: Darstellung, Sortierung, Reaktionen, Gruppen.
import { useSyncExternalStore } from 'react'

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
    /* voller Speicher: nur im Speicher halten */
  }
  listeners.get(key)?.forEach((fn) => fn())
}

/** Liest einen Wert und rendert neu, wenn er sich ändert (auch aus anderen Komponenten). */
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

// ---- benannte Schlüssel ----
export const PREF = {
  theme: 'theme',
  projectOrder: 'projectOrder',
  projectUnread: 'projectUnread',
  projectSort: 'projectsSort',
  projectGroupByType: 'projectsGroupByType',
  sidebarGroups: 'sidebarGroups',
  reactions: 'reactions',
  /** Einrichtung beim ersten Start: true = erledigt/übersprungen, false = erneut zeigen. */
  onboardingDone: 'onboardingDone',
  /** Bibliothek: Reiter, Quelle, Projekt, Typ, Sortierung, Raster/Liste (lib/library.ts LibraryFilters). */
  library: 'library',
  /** Bibliothek: früher lokal angepinnte Einträge (LibraryRef[]) – nur noch Quelle der einmaligen Übernahme in die DB. */
  libraryPins: 'libraryPins',
  /** Bibliothek: zuletzt geöffnete Einträge (LibraryRef[], neueste zuerst). */
  libraryOpened: 'libraryOpened',
  /** Bibliothek: eigene Ordner (LibraryFolder[]); die Zuordnung der Einträge liegt in der DB (components/library/prefs.ts). */
  libraryFolders: 'libraryFolders',
  /** Einmaliger Entwurf für das Eingabefeld der Startseite (z. B. aus „Etwas Neues erstellen“). */
  homeDraft: 'homeDraft',
  /** Einmalige Pille für die Startseite (ID einer Kachel aus „Etwas Neues erstellen“). */
  homeDraftTag: 'homeDraftTag',
  /** Breite der Seitenleiste in px (ziehbar). */
  sidebarWidth: 'sidebarWidth',
  /** Breiten des rechten Panels je Ansicht in px; fehlt ein Wert, gilt die Standardbreite. */
  rightWidths: 'rightWidths'
} as const

export const SIDEBAR_WIDTH = { default: 264, min: 208, max: 440, collapseBelow: 160 } as const

export type ProjectSort = 'updated' | 'created' | 'alpha'

/** Reaktionen je Nachricht: { [messageId]: { [emoji]: count } } – nur lokal. */
export type ReactionMap = Record<string, Record<string, number>>
