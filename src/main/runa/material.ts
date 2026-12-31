// Collects what Runa looks at: chat, threads and the work of one thread including its changes.
import type { Message, Project, Thread } from '@shared/types'
import { splitAttachments } from '@shared/attachments'
import type { RunaMandate } from '@shared/api/runa'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { getRepo } from '../context'
import { buildCoordinatorHistory, coordinatorView } from '../coordinator/coordinator'
import { threadDiff, threadFileDiff } from '../review/diff'
import { buildProjectContext } from '../services/memory'
import { readGoal } from './goal'
import type { LookMaterial } from './prompt'

const DIFF_CHARS = 12_000
const NOISE = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Podfile\.lock|Cargo\.lock)$|\.(map|min\.js|svg)$/
const WORKING: Thread['status'][] = ['queued', 'running']

export const threadsRunning = (projectId: string): boolean => getRepo().listThreads(projectId).some((x) => WORKING.includes(x.status))

/** Messages that say something about the state; what Runa and the automatic reports write is not news to her. */
const isNews = (m: Message): boolean => m.kind === 'text' && !m.meta.runa && !m.meta.auto

/** Same value = nothing happened since the last look. */
export function fingerprint(projectId: string): string {
  const repo = getRepo()
  // Not updatedAt: it also moves when the user merely opens a thread
  const threads = repo.listThreads(projectId).map((x) => `${x.id}:${x.status}:${repo.listMessages(projectId, x.id, 1).at(-1)?.id ?? ''}`)
  const last = repo.listMessages(projectId, null, 200).filter(isNews).at(-1)
  return createHash('sha1').update(JSON.stringify([threads.sort(), last?.id ?? null, last?.content ?? null, readGoal(projectId)])).digest('hex')
}

async function changesOf(threadId: string): Promise<string> {
  try {
    const diff = await threadDiff(threadId)
    if (!diff.available || !diff.files.length) return ''
    const list = diff.files.slice(0, 60).map((f) => `${f.status} ${f.path} (+${f.additions ?? '?'} -${f.deletions ?? '?'})`)
    if (diff.files.length > 60) list.push(`… and ${diff.files.length - 60} more`)
    let out = `${list.join('\n')}\n`
    for (const f of diff.files) {
      if (f.binary || NOISE.test(f.path)) continue
      if (out.length >= DIFF_CHARS) {
        out += '\n[… more changes: open the files]'
        break
      }
      const d = await threadFileDiff(threadId, f.path, 400)
      const body = d.lines.map((l) => `${l.kind === 'add' ? '+' : l.kind === 'del' ? '-' : ' '}${l.text}`).join('\n')
      const room = DIFF_CHARS - out.length
      out += `\n--- ${f.path}\n${body.length > room ? `${body.slice(0, room)}\n[… truncated]` : body}\n`
    }
    return out
  } catch (err) {
    console.warn('[runa] changes not readable:', (err as Error).message)
    return ''
  }
}

/** The thread she looks at: the given one, else the last one that delivered something. */
export function workThread(projectId: string, threadId: string | null): Thread | null {
  const repo = getRepo()
  if (threadId) return repo.getThread(threadId)
  return (
    repo
      .listThreads(projectId)
      .filter((x) => !WORKING.includes(x.status))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0] ?? null
  )
}

export async function lookMaterial(project: Project, mandate: RunaMandate | null, thread: Thread | null, input: { reason: string; question: string | null }): Promise<LookMaterial> {
  const repo = getRepo()
  const summary = thread ? (repo.listMessages(project.id, thread.id, 200).filter((m) => m.role === 'thread' && m.kind === 'text' && m.content.trim()).at(-1)?.content ?? '') : ''
  // Also what the user wrote in the thread itself: some only write there. The goal is their word too
  const written = [null, ...(thread ? [thread.id] : [])]
    .flatMap((id) => repo.listMessages(project.id, id, 200))
    .filter((m) => m.role === 'user' && m.kind === 'text')
    .sort((x, y) => y.createdAt.localeCompare(x.createdAt))
    .map((m) => splitAttachments(m.content).text)
  const threads = [...repo.listThreads(project.id)].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 20)
  return {
    ...input,
    fromUser: [...written, ...(mandate ? [mandate.goal] : [])],
    mandate,
    goal: readGoal(project.id).goal,
    context: buildProjectContext(project.id, { maxChars: 12_000 }),
    chat: buildCoordinatorHistory(coordinatorView(repo.listMessages(project.id, null, 200)), 6000),
    threads: threads.map((x) => ({ title: x.title, status: x.status, step: x.stepText })),
    work: thread ? { title: thread.title, summary: summary.trim().slice(0, 4000), folder: thread.worktreePath && existsSync(thread.worktreePath) ? thread.worktreePath : null, diff: await changesOf(thread.id) } : null
  }
}
