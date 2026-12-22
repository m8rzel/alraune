// Library: extra data for entries. Pins and folder assignments live in the main process (settings, they move along
// when switching devices), here with cache and subscription so the UI reacts immediately. The folders themselves
// (name, order, empty folders) and "recently opened" stay local; if an assigned folder is missing, it is created implicitly.
import { useMemo, useSyncExternalStore } from 'react'
import type { LibraryPrefs } from '@shared/api/hub'
import { friendlyError, invoke, onUiEvent } from '../../lib/api'
import { getPref, PREF, setPref, usePref } from '../../lib/prefs'
import { recordOpened, typeOf, type LibraryEntry, type LibraryFolder, type LibraryRef, type LibraryType } from '../../lib/library'
import { toast } from '../../lib/toast'

export const useOpened = () => usePref<LibraryRef[]>(PREF.libraryOpened, [])

export const refOf = (e: LibraryEntry): Omit<LibraryRef, 'at'> => ({ key: e.id, title: e.title, projectId: e.projectId, type: typeOf(e) })

/** Records "opened" (for sorting, the grey line and the sidebar's "Recent items"). */
export function noteOpened(ref: Omit<LibraryRef, 'at'>): void {
  setPref(PREF.libraryOpened, recordOpened(getPref<LibraryRef[]>(PREF.libraryOpened, []), ref, new Date().toISOString()))
}

/** Docs are stored under "doc:<id>". */
export const docIdOf = (key: string): string | null => (key.startsWith('doc:') ? key.slice(4) : null)

// ---------- Synchronized state (main process) ----------

interface SyncedState {
  pins: LibraryRef[]
  /** Entry → folder name */
  folders: Record<string, string>
}
const EMPTY: SyncedState = { pins: [], folders: {} }
/** The one-time migration of the earlier localStorage values is done. */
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
    /* Main process not ready (yet) – the next notification loads again */
  }
}

/** Migrate earlier local pins and folder assignments into the database once. */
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
    /* try again at the next start */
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

/** Writes a change through; the UI shows it immediately, on errors it reloads. */
function persist(calls: Promise<unknown>[]): void {
  if (!calls.length) return
  loadSeq++ // loads in progress must not overwrite the optimistic state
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

/** Pinned artifacts and docs (synchronized). */
export function usePins(): [LibraryRef[], (next: LibraryRef[]) => void] {
  const s = useSyncExternalStore(subscribe, snapshot)
  return [s.pins, setPins]
}

/** Folders (defined locally, plus implicitly from the assignment) with entries from the synchronized assignment. */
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
      // Folder from another device: created here implicitly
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
  // Locally only the folders themselves; the old assignment stays until the one-time migration has run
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
  // Before the migration the local assignments don't count yet – they come from the DB after the migration
  const folders = useMemo(() => deriveFolders(defs, s.folders), [defs, s.folders])
  return [folders, setFolders]
}
