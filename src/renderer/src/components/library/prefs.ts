// Bibliothek: Zusatzdaten zu Einträgen. Angepinntes und Ordner-Zuordnung liegen im Hauptprozess (settings, ziehen
// beim Gerätewechsel mit), hier mit Cache und Abo, damit die Oberfläche sofort reagiert. Die Ordner selbst
// (Name, Reihenfolge, leere Ordner) und „zuletzt geöffnet“ bleiben lokal; fehlt ein zugeordneter Ordner, entsteht er implizit.
import { useMemo, useSyncExternalStore } from 'react'
import type { LibraryPrefs } from '@shared/api/hub'
import { friendlyError, invoke, onUiEvent } from '../../lib/api'
import { getPref, PREF, setPref, usePref } from '../../lib/prefs'
import { recordOpened, typeOf, type LibraryEntry, type LibraryFolder, type LibraryRef, type LibraryType } from '../../lib/library'
import { toast } from '../../lib/toast'

export const useOpened = () => usePref<LibraryRef[]>(PREF.libraryOpened, [])

export const refOf = (e: LibraryEntry): Omit<LibraryRef, 'at'> => ({ key: e.id, title: e.title, projectId: e.projectId, type: typeOf(e) })

/** Merkt „geöffnet“ (für Sortierung, graue Zeile und „Letzte Elemente“ der Seitenleiste). */
export function noteOpened(ref: Omit<LibraryRef, 'at'>): void {
  setPref(PREF.libraryOpened, recordOpened(getPref<LibraryRef[]>(PREF.libraryOpened, []), ref, new Date().toISOString()))
}

/** Docs liegen unter „doc:<id>“. */
export const docIdOf = (key: string): string | null => (key.startsWith('doc:') ? key.slice(4) : null)

// ---------- Synchronisierter Stand (Hauptprozess) ----------

interface SyncedState {
  pins: LibraryRef[]
  /** Eintrag → Ordnername */
  folders: Record<string, string>
}
const EMPTY: SyncedState = { pins: [], folders: {} }
/** Einmalige Übernahme der früheren localStorage-Werte ist erledigt. */
const MIGRATED = 'libraryPrefsMigrated'

let state: SyncedState = EMPTY
let started = false
let loadSeq = 0
const listeners = new Set<() => void>()

function publish(next: SyncedState): void {
  state = next
  listeners.forEach((fn) => fn())
}

function fromServer(p: LibraryPrefs): SyncedState {
  return { pins: p.pins.map((x) => ({ ...x, type: x.type as LibraryType })), folders: p.folders }
}

async function load(): Promise<void> {
  const seq = ++loadSeq
  try {
    const p = await invoke('hub.library.prefs')
    if (seq === loadSeq) publish(fromServer(p))
  } catch {
    /* Hauptprozess (noch) nicht bereit – der nächste Hinweis lädt erneut */
  }
}

/** Frühere lokale Pins und Ordner-Zuordnungen einmalig in die Datenbank übernehmen. */
async function migrateLocal(): Promise<void> {
  if (getPref<boolean>(MIGRATED, false)) return
  const pins = getPref<LibraryRef[]>(PREF.libraryPins, [])
  const folders = getPref<LibraryFolder[]>(PREF.libraryFolders, [])
  const assign: Record<string, string> = {}
  for (const f of folders) for (const key of f.itemIds ?? []) if (!(key in assign)) assign[key] = f.name
  try {
    if (pins.length || Object.keys(assign).length) await invoke('hub.library.importLocal', { pins: pins.map((p) => ({ key: p.key, type: p.type, at: p.at })), folders: assign })
    setPref(MIGRATED, true)
  } catch {
    /* beim nächsten Start erneut versuchen */
  }
}

function start(): void {
  if (started) return
  started = true
  onUiEvent((e) => {
    if (e.type === 'library.updated') void load()
  })
  void migrateLocal().then(load)
}

function subscribe(cb: () => void): () => void {
  start()
  listeners.add(cb)
  return () => listeners.delete(cb)
}
const snapshot = () => state

/** Schreibt eine Änderung durch; die Oberfläche zeigt sie sofort, bei Fehlern wird neu geladen. */
function persist(calls: Promise<unknown>[]): void {
  if (!calls.length) return
  loadSeq++ // laufende Ladevorgänge dürfen den optimistischen Stand nicht überschreiben
  Promise.all(calls).catch((err) => {
    toast.error(friendlyError(err))
    void load()
  })
}

function setPins(next: LibraryRef[]): void {
  const before = new Map(state.pins.map((p) => [p.key, p]))
  const after = new Map(next.map((p) => [p.key, p]))
  const calls: Promise<unknown>[] = []
  for (const p of next) {
    const old = before.get(p.key)
    if (!old || old.type !== p.type || old.at !== p.at) calls.push(invoke('hub.library.setPin', p.key, { type: p.type, at: p.at }))
  }
  for (const key of before.keys()) if (!after.has(key)) calls.push(invoke('hub.library.setPin', key, null))
  publish({ ...state, pins: next })
  persist(calls)
}

/** Angepinnte Artefakte und Docs (synchronisiert). */
export function usePins(): [LibraryRef[], (next: LibraryRef[]) => void] {
  const s = useSyncExternalStore(subscribe, snapshot)
  return [s.pins, setPins]
}

/** Ordner (lokal definiert, plus implizit aus der Zuordnung) mit Einträgen aus der synchronisierten Zuordnung. */
export function deriveFolders(defs: LibraryFolder[], assign: Record<string, string>): LibraryFolder[] {
  const byName = new Map<string, LibraryFolder>()
  const out: LibraryFolder[] = []
  for (const d of defs) {
    const f = { ...d, itemIds: [] as string[] }
    out.push(f)
    if (!byName.has(d.name)) byName.set(d.name, f)
  }
  for (const [key, name] of Object.entries(assign)) {
    let f = byName.get(name)
    if (!f) {
      // Ordner von einem anderen Gerät: entsteht hier implizit
      f = { id: `name:${name}`, name, itemIds: [], createdAt: '' }
      byName.set(name, f)
      out.push(f)
    }
    f.itemIds.push(key)
  }
  return out
}

function setFolders(next: LibraryFolder[]): void {
  const assign: Record<string, string> = {}
  for (const f of next) for (const key of f.itemIds) if (!(key in assign)) assign[key] = f.name
  const calls: Promise<unknown>[] = []
  for (const [key, name] of Object.entries(assign)) if (state.folders[key] !== name) calls.push(invoke('hub.library.setFolder', key, name))
  for (const key of Object.keys(state.folders)) if (!(key in assign)) calls.push(invoke('hub.library.setFolder', key, null))
  // Lokal nur die Ordner selbst; die alte Zuordnung bleibt stehen, bis die einmalige Übernahme gelaufen ist
  const migrated = getPref<boolean>(MIGRATED, false)
  setPref(
    PREF.libraryFolders,
    next.map((f) => ({ ...f, itemIds: migrated ? [] : f.itemIds }))
  )
  publish({ ...state, folders: assign })
  persist(calls)
}

export function useFolders(): [LibraryFolder[], (next: LibraryFolder[]) => void] {
  const [defs] = usePref<LibraryFolder[]>(PREF.libraryFolders, [])
  const s = useSyncExternalStore(subscribe, snapshot)
  // Vor der Übernahme zählen noch die lokalen Zuordnungen nicht mit – sie kommen nach der Migration aus der DB
  const folders = useMemo(() => deriveFolders(defs, s.folders), [defs, s.folders])
  return [folders, setFolders]
}
