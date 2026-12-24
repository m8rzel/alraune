// What stays on this machine when sharing: files and images attached to messages (as a path block in the text,
// shared/attachments.ts), and result files of runs (message kind result_files). Only text is shared –
// the files themselves never go along. Pure database logic, tested in tests/share-unit.test.ts.
import { splitAttachments } from '@shared/attachments'
import type { LocalFilesInfo } from '@shared/api/share'
import type { Repo } from '../db/repo'

/** Counts attachments and result files of a project (threadId: only this thread's) */
export function countLocalFiles(repo: Repo, projectId: string, threadId?: string | null): LocalFilesInfo {
  const where = threadId ? 'project_id = ? AND thread_id = ?' : 'project_id = ?'
  const args = threadId ? [projectId, threadId] : [projectId]
  const rows = repo.db
    .prepare(`SELECT kind, content, meta FROM messages WHERE ${where} AND (kind = 'result_files' OR (kind = 'text' AND role = 'user'))`)
    .all(...args) as { kind: string; content: string; meta: string }[]
  let attachments = 0
  let resultFiles = 0
  // Attached images and videos are in the thread and in the project chat: one file, counted once
  const seen = new Set<string>()
  for (const r of rows) {
    if (r.kind === 'text') {
      attachments += splitAttachments(r.content).attachments.filter((a) => a.kind !== 'doc').length
      continue
    }
    try {
      const files = (JSON.parse(r.meta || '{}') as { files?: unknown }).files
      if (!Array.isArray(files)) continue
      for (const f of files as { path?: unknown }[]) {
        if (typeof f?.path === 'string') {
          if (seen.has(f.path)) continue
          seen.add(f.path)
        }
        resultFiles++
      }
    } catch {
      // broken metadata does not count
    }
  }
  return { attachments, resultFiles }
}
