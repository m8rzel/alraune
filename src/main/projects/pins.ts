// Angeheftete Dateien je Projekt (Tabelle project_pins). Gespeichert wird der Pfad relativ zum Projektordner,
// geprüft per realpath: nur Dateien/Ordner, die wirklich im Projektordner liegen – ein Symlink nach draußen zählt nicht.
// Ohne Electron, testbar. Leitstand liest die Dateien nicht, es gibt nur die Pfade als Kontext weiter.
import { realpathSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'
import type { PinnedFile } from '@shared/api/project-tools'
import { getRepo } from '../context'
import { nowIso } from '../db/db'
import { t } from '@shared/i18n'

const MAX_PINS = 50

/** Ergebnis der Pfadprüfung: relativer Pfad oder Grund der Ablehnung. */
export type PinCheck = { ok: true; rel: string; abs: string; isDir: boolean; size: number | null } | { ok: false; reason: string }

/**
 * Prüft einen Pfad (absolut oder relativ zum Projektordner): muss existieren und nach realpath innerhalb des
 * (ebenfalls realpath-aufgelösten) Projektordners liegen. Der Projektordner selbst und `.git` sind ausgeschlossen.
 */
export function checkPinPath(projectPath: string, input: string): PinCheck {
  if (typeof input !== 'string' || !input.trim() || input.includes('\0')) return { ok: false, reason: t('No path given.') }
  let root: string
  try {
    root = realpathSync(projectPath)
  } catch {
    return { ok: false, reason: t('The project folder is missing.') }
  }
  const candidate = isAbsolute(input) ? input : join(projectPath, input)
  let real: string
  try {
    real = realpathSync(candidate)
  } catch {
    return { ok: false, reason: t('The file does not exist (anymore).') }
  }
  if (real === root) return { ok: false, reason: t('The project folder itself cannot be pinned.') }
  if (!real.startsWith(root + sep)) return { ok: false, reason: t('Outside the project folder (not allowed via symlinks either).') }
  const rel = relative(root, real)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return { ok: false, reason: t('Outside the project folder.') }
  const parts = rel.split(sep)
  if (parts.includes('.git')) return { ok: false, reason: t('Files in the .git folder cannot be pinned.') }
  const st = statSync(real)
  return { ok: true, rel: parts.join('/'), abs: real, isDir: st.isDirectory(), size: st.isDirectory() ? null : st.size }
}

function projectPath(projectId: string): string {
  const p = getRepo().getProject(projectId)
  if (!p) throw new Error(t('Project not found'))
  return p.path
}

export function listPins(projectId: string): PinnedFile[] {
  const path = projectPath(projectId)
  const rows = getRepo().db.prepare('SELECT path, created_at FROM project_pins WHERE project_id = ? ORDER BY created_at, path').all(projectId) as { path: string; created_at: string }[]
  return rows.map((r) => {
    const c = checkPinPath(path, r.path)
    // Ein Eintrag zählt nur, wenn er nach realpath noch auf sich selbst zeigt (sonst wurde z. B. ein Symlink umgebogen).
    if (c.ok && c.rel === r.path) return { path: r.path, ok: true, isDir: c.isDir, size: c.size, problem: null, createdAt: r.created_at }
    return { path: r.path, ok: false, isDir: false, size: null, problem: c.ok ? t('The path now points somewhere else.') : c.reason, createdAt: r.created_at }
  })
}

export function addPin(projectId: string, input: string): PinnedFile[] {
  const c = checkPinPath(projectPath(projectId), input)
  if (!c.ok) throw new Error(c.reason)
  const db = getRepo().db
  const count = (db.prepare('SELECT COUNT(*) AS n FROM project_pins WHERE project_id = ?').get(projectId) as { n: number }).n
  const exists = db.prepare('SELECT 1 FROM project_pins WHERE project_id = ? AND path = ?').get(projectId, c.rel)
  if (!exists && count >= MAX_PINS) throw new Error(t('At most {count} pinned files per project.', { count: MAX_PINS }))
  db.prepare('INSERT OR IGNORE INTO project_pins (project_id, path, created_at) VALUES (?, ?, ?)').run(projectId, c.rel, nowIso())
  return listPins(projectId)
}

export function removePin(projectId: string, path: string): PinnedFile[] {
  getRepo().db.prepare('DELETE FROM project_pins WHERE project_id = ? AND path = ?').run(projectId, String(path))
  return listPins(projectId)
}

/** Abschnitt für den Projekt-Kontext (Koordinator und Threads): nur gültige Pfade, keine Inhalte. Leer, wenn nichts angeheftet. */
export function pinnedContextSection(projectId: string): string {
  let pins: PinnedFile[]
  try {
    pins = listPins(projectId).filter((p) => p.ok)
  } catch {
    return ''
  }
  if (!pins.length) return ''
  const lines = pins.map((p) => `- ${p.path}${p.isDir ? '/' : ''}`)
  return `## Pinned files\nMarked as important by the user (paths relative to the working folder, at the same place in the thread worktree). Read them when needed:\n${lines.join('\n')}`
}

