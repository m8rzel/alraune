// Bibliothek: lokale Zusatzdaten ohne Backend (angepinnt, zuletzt geöffnet, Ordner) als renderer-Prefs.
import { getPref, PREF, setPref, usePref } from '../../lib/prefs'
import { recordOpened, typeOf, type LibraryEntry, type LibraryFolder, type LibraryRef } from '../../lib/library'

export const usePins = () => usePref<LibraryRef[]>(PREF.libraryPins, [])
export const useOpened = () => usePref<LibraryRef[]>(PREF.libraryOpened, [])
export const useFolders = () => usePref<LibraryFolder[]>(PREF.libraryFolders, [])

export const refOf = (e: LibraryEntry): Omit<LibraryRef, 'at'> => ({ key: e.id, title: e.title, projectId: e.projectId, type: typeOf(e) })

/** Merkt „geöffnet“ (für Sortierung, graue Zeile und „Letzte Elemente“ der Seitenleiste). */
export function noteOpened(ref: Omit<LibraryRef, 'at'>): void {
  setPref(PREF.libraryOpened, recordOpened(getPref<LibraryRef[]>(PREF.libraryOpened, []), ref, new Date().toISOString()))
}

/** Docs liegen unter „doc:<id>“. */
export const docIdOf = (key: string): string | null => (key.startsWith('doc:') ? key.slice(4) : null)
