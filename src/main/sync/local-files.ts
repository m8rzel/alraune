// Was beim Teilen auf diesem Rechner bleibt: Dateien und Bilder, die an Nachrichten hängen (als Pfad-Block im Text,
// shared/attachments.ts), und Ergebnis-Dateien von Läufen (Nachrichtenart result_files). Mit geteilt wird nur Text –
// die Dateien selbst gehen nie mit. Reine Datenbank-Logik, getestet in tests/share-unit.test.ts.
import { splitAttachments } from '@shared/attachments'
import type { LocalFilesInfo } from '@shared/api/share'
import type { Repo } from '../db/repo'

/** Zählt Anhänge und Ergebnis-Dateien eines Projekts (threadId: nur dieses Threads) */
export function countLocalFiles(repo: Repo, projectId: string, threadId?: string | null): LocalFilesInfo {
  const where = threadId ? 'project_id = ? AND thread_id = ?' : 'project_id = ?'
  const args = threadId ? [projectId, threadId] : [projectId]
  const rows = repo.db
    .prepare(`SELECT kind, content, meta FROM messages WHERE ${where} AND (kind = 'result_files' OR (kind = 'text' AND role = 'user'))`)
    .all(...args) as { kind: string; content: string; meta: string }[]
  let attachments = 0
  let resultFiles = 0
  for (const r of rows) {
    if (r.kind === 'text') {
      attachments += splitAttachments(r.content).attachments.filter((a) => a.kind !== 'doc').length
      continue
    }
    try {
      const files = (JSON.parse(r.meta || '{}') as { files?: unknown }).files
      if (Array.isArray(files)) resultFiles += files.length
    } catch {
      // kaputte Metadaten zählen nicht
    }
  }
  return { attachments, resultFiles }
}
