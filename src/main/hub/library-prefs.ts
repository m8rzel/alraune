// Bibliothek: Angepinntes und Ordner-Zuordnung je Artefakt/Doc in der Tabelle settings, damit beides beim
// Gerätewechsel mitzieht (handoff/bundle.ts nimmt die Schlüssel der Artefakte und Docs des Projekts mit).
// Schlüssel: library.pin.<eintrag> (Wert { type, at }) und library.folder.<eintrag> (Wert: Ordnername).
// <eintrag> ist die Artefakt-ID bzw. „doc:<docId>“ – wie in der Oberfläche (LibraryEntry.id).
import type { LibraryPin, LibraryPrefs } from '@shared/api/hub'
import { emitUi } from '../bus'
import { getRepo } from '../context'
import { displayTitle } from '@shared/notice-text'
import { t } from '@shared/i18n'

type Row = Record<string, any>
const db = () => getRepo().db

export const LIBRARY_PIN_PREFIX = 'library.pin.'
export const LIBRARY_FOLDER_PREFIX = 'library.folder.'
const MAX_FOLDER_NAME = 120
const MAX_TYPE = 40

const docIdOf = (key: string): string | null => (key.startsWith('doc:') ? key.slice(4) : null)

/** Projekt und Titel des Eintrags oder null, wenn es ihn nicht (mehr) gibt. */
function targetOf(key: string): { projectId: string; title: string } | null {
  const docId = docIdOf(key)
  const r = docId
    ? (db().prepare('SELECT project_id, title FROM hub_docs WHERE id = ?').get(docId) as Row | undefined)
    : (db().prepare('SELECT project_id, title FROM artifacts WHERE id = ?').get(key) as Row | undefined)
  return r ? { projectId: r.project_id as string, title: r.title as string } : null
}

function parse(raw: unknown): unknown {
  try {
    return JSON.parse(String(raw))
  } catch {
    return null
  }
}

/** Angepinntes (älteste zuerst) und Ordner-Zuordnung; Einträge ohne Artefakt/Doc fallen weg. */
export function getLibraryPrefs(): LibraryPrefs {
  const rows = db().prepare("SELECT key, value FROM settings WHERE key LIKE 'library.pin.%' OR key LIKE 'library.folder.%'").all() as Row[]
  const pins: LibraryPin[] = []
  const folders: Record<string, string> = {}
  for (const r of rows) {
    const k = String(r.key)
    if (k.startsWith(LIBRARY_PIN_PREFIX)) {
      const key = k.slice(LIBRARY_PIN_PREFIX.length)
      const t = targetOf(key)
      const v = parse(r.value) as { type?: unknown; at?: unknown } | null
      if (!t || !v) continue
      pins.push({ key, title: displayTitle(t.title), projectId: t.projectId, type: typeof v.type === 'string' ? v.type : 'other', at: typeof v.at === 'string' ? v.at : '' })
    } else {
      const key = k.slice(LIBRARY_FOLDER_PREFIX.length)
      const name = parse(r.value)
      if (typeof name === 'string' && name && targetOf(key)) folders[key] = name
    }
  }
  pins.sort((a, b) => a.at.localeCompare(b.at))
  return { pins, folders }
}

function requireTarget(key: string): void {
  if (typeof key !== 'string' || !key || !targetOf(key)) throw new Error(t('Entry not found'))
}

function changed(): void {
  emitUi({ type: 'library.updated' })
}

/** Anpinnen (pin = { type, at }) oder lösen (null). */
export function setLibraryPin(key: string, pin: { type: string; at: string } | null, notify = true): void {
  if (pin === null) db().prepare('DELETE FROM settings WHERE key = ?').run(LIBRARY_PIN_PREFIX + key)
  else {
    requireTarget(key)
    const type = String(pin.type ?? 'other').slice(0, MAX_TYPE)
    const at = typeof pin.at === 'string' && !Number.isNaN(Date.parse(pin.at)) ? pin.at : new Date().toISOString()
    getRepo().setSetting(LIBRARY_PIN_PREFIX + key, { type, at })
  }
  if (notify) changed()
}

/** In einen Ordner legen (Name) oder auf die oberste Ebene nehmen (null). */
export function setLibraryFolder(key: string, folder: string | null, notify = true): void {
  const name = folder?.replace(/\s+/g, ' ').trim() ?? ''
  if (!name) db().prepare('DELETE FROM settings WHERE key = ?').run(LIBRARY_FOLDER_PREFIX + key)
  else {
    requireTarget(key)
    if (name.length > MAX_FOLDER_NAME) throw new Error(t('The folder name is longer than {max} characters', { max: MAX_FOLDER_NAME }))
    getRepo().setSetting(LIBRARY_FOLDER_PREFIX + key, name)
  }
  if (notify) changed()
}

/**
 * Einmalige Übernahme der früheren localStorage-Werte. Vorhandene DB-Werte gewinnen (z. B. schon von einem anderen
 * Gerät übertragen); Einträge, die es nicht mehr gibt, werden übersprungen. Liefert die Zahl übernommener Werte.
 */
export function importLocalLibraryPrefs(input: { pins?: { key: string; type: string; at: string }[]; folders?: Record<string, string> }): number {
  let n = 0
  const has = (k: string) => !!db().prepare('SELECT 1 FROM settings WHERE key = ?').get(k)
  db().transaction(() => {
    for (const p of input.pins ?? []) {
      if (!p || typeof p.key !== 'string' || !targetOf(p.key) || has(LIBRARY_PIN_PREFIX + p.key)) continue
      setLibraryPin(p.key, { type: p.type, at: p.at }, false)
      n++
    }
    for (const [key, name] of Object.entries(input.folders ?? {})) {
      if (typeof name !== 'string' || !name.trim() || name.trim().length > MAX_FOLDER_NAME || !targetOf(key) || has(LIBRARY_FOLDER_PREFIX + key)) continue
      setLibraryFolder(key, name, false)
      n++
    }
  })()
  if (n) changed()
  return n
}

/** Nach dem Löschen eines Artefakts/Docs: seine Schlüssel entfernen. */
export function forgetLibraryKeys(key: string): void {
  db().prepare('DELETE FROM settings WHERE key IN (?, ?)').run(LIBRARY_PIN_PREFIX + key, LIBRARY_FOLDER_PREFIX + key)
  changed()
}
