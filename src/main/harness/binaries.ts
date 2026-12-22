// User-chosen path to the CLI per harness (setting harness.binaryPaths, applies only on this device).
// Leitstand only runs the CLI for detection (--version); it never signs in.
import { accessSync, constants, statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import type { HarnessBinaryState } from '@shared/api/project-tools'
import type { HarnessId } from '@shared/types'
import { HARNESS_IDS } from '@shared/types'
import { getRepo } from '../context'
import { setBinaryOverride } from './util'
import { t } from '@shared/i18n'

/** Program name under which the adapters look for the CLI (findBinary). */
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

/** Checks a path: absolute, file, executable. Throws with a German message. */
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

/** Apply stored paths to the search (at startup and after each change). */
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
