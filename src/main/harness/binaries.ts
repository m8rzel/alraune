// Selbst gewählter Pfad zur CLI je Harness (Einstellung harness.binaryPaths, gilt nur auf diesem Gerät).
// Leitstand führt die CLI nur zur Erkennung (--version) aus; angemeldet wird nie.
import { accessSync, constants, statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import type { HarnessBinaryState } from '@shared/api/project-tools'
import type { HarnessId } from '@shared/types'
import { HARNESS_IDS } from '@shared/types'
import { getRepo } from '../context'
import { setBinaryOverride } from './util'
import { t } from '@shared/i18n'

/** Programmname, unter dem die Adapter die CLI suchen (findBinary). */
export const BINARY_NAMES: Record<HarnessId, string> = { 'claude-code': 'claude', codex: 'codex', gemini: 'gemini', opencode: 'opencode', grok: 'grok' }
const KEY = 'harness.binaryPaths'

export function isHarnessId(id: unknown): id is HarnessId {
  return typeof id === 'string' && (HARNESS_IDS as readonly string[]).includes(id)
}

function stored(): Partial<Record<HarnessId, string>> {
  const v = getRepo().getSetting<Record<string, unknown>>(KEY, {})
  const out: Partial<Record<HarnessId, string>> = {}
  for (const [k, p] of Object.entries(v ?? {})) if (isHarnessId(k) && typeof p === 'string' && p) out[k] = p
  return out
}

/** Prüft einen Pfad: absolut, Datei, ausführbar. Wirft mit deutscher Meldung. */
export function validateBinary(path: string): void {
  if (typeof path !== 'string' || !isAbsolute(path)) throw new Error(t('Please choose an absolute path.'))
  let st
  try {
    st = statSync(path)
  } catch {
    throw new Error(t('The file does not exist.'))
  }
  if (!st.isFile()) throw new Error(t('That is not a file.'))
  try {
    accessSync(path, constants.X_OK)
  } catch {
    throw new Error(t('The file is not executable.'))
  }
}

/** Gespeicherte Pfade in die Suche übernehmen (beim Start und nach jeder Änderung). */
export function applyBinaryOverrides(): void {
  const s = stored()
  for (const id of HARNESS_IDS) setBinaryOverride(BINARY_NAMES[id], s[id] ?? null)
}

export function binaryStates(): HarnessBinaryState[] {
  const s = stored()
  return HARNESS_IDS.map((id) => ({ harness: id, custom: s[id] ?? null }))
}

export function setCustomBinary(id: HarnessId, path: string | null): void {
  if (!isHarnessId(id)) throw new Error(t('Unknown harness'))
  if (path) validateBinary(path)
  const s = stored()
  if (path) s[id] = path
  else delete s[id]
  getRepo().setSetting(KEY, s)
  applyBinaryOverrides()
}
