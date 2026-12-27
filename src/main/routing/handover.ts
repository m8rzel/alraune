// Handover context on a harness switch in the middle of a thread (manually or as fallback on limit).
// Deterministically shortened, without LLM costs. The new harness gets no foreign session ID, but this text.
import { execFile } from 'node:child_process'
import type { ChecklistItem, HarnessId, Message } from '@shared/types'
import { HARNESS_LABELS } from '@shared/types'
import { PRODUCT_NAME } from '@shared/brand'

export interface HandoverInput {
  title: string
  from: HarnessId
  to: HarnessId
  /** Reason for the switch, e.g. "du hast umgestellt" or "Claude-Code-Limit bis 18:30". */
  reason: string
  /** Goal of the project (Markdown), null = none. */
  goal: string | null
  /** Titles of the memory documents (the content is already in the project context). */
  memoryTitles: string[]
  checklist: Pick<ChecklistItem, 'text' | 'state'>[]
  messages: Pick<Message, 'role' | 'kind' | 'content' | 'meta'>[]
  git: { status: string; diffStat: string } | null
}

export interface HandoverOptions {
  maxMessages?: number
  perMessageChars?: number
  maxChars?: number
}

const clip = (s: string, n: number) => {
  const t = s.trim()
  if (t.length <= n) return t
  const head = Math.ceil(n * 0.7)
  return `${t.slice(0, head).trimEnd()} […] ${t.slice(t.length - (n - head - 6)).trimStart()}`
}

function who(m: HandoverInput['messages'][number]): string {
  if (m.role === 'user') return 'User'
  if (m.meta?.runa) return 'Runa (second opinion, not the user)'
  if (m.role === 'coordinator') return 'Coordinator'
  if (m.role === 'thread') {
    const h = typeof m.meta?.harness === 'string' ? (HARNESS_LABELS as Record<string, string>)[m.meta.harness] : null
    return h ? `Agent (${h})` : 'Agent'
  }
  return 'System'
}

/**
 * Result files of the thread (messages kind 'result_files'): paths relative to the work folder, newest last,
 * without duplicates. This way the new harness knows what has already been produced and can build on it.
 */
export function resultFileLines(messages: HandoverInput['messages'], max = 30): string[] {
  const seen = new Map<string, string>()
  for (const m of messages) {
    if (m.kind !== 'result_files') continue
    const meta = m.meta as { files?: { path: string; size?: number }[]; root?: string | null; location?: string } | undefined
    const root = meta?.root ? meta.root.replace(/\/+$/, '') + '/' : null
    const where = meta?.location && meta.location !== 'local' ? ` (on ${meta.location.replace(/^ssh:/, '')})` : ''
    for (const f of meta?.files ?? []) {
      const shown = root && f.path.startsWith(root) ? f.path.slice(root.length) : f.path
      seen.delete(f.path)
      seen.set(f.path, `- ${shown}${where}`)
    }
  }
  const all = [...seen.values()]
  return all.length > max ? [...all.slice(-max), `- … and ${all.length - max} older`] : all
}

/** Builds the handover text (Markdown). */
export function buildHandoverContext(input: HandoverInput, opts: HandoverOptions = {}): string {
  const maxMessages = opts.maxMessages ?? 12
  const per = opts.perMessageChars ?? 700
  const maxChars = opts.maxChars ?? 9000
  const out: string[] = [`### Handover from ${HARNESS_LABELS[input.from]} to ${HARNESS_LABELS[input.to]}`, `Thread: ${input.title}`, `Reason: ${input.reason}`]

  if (input.goal?.trim()) out.push(`### Vision\n${clip(input.goal, 1500)}`)
  if (input.memoryTitles.length) out.push(`### Project memory\nFully included in the project context above: ${input.memoryTitles.join(', ')}.`)
  if (input.checklist.length)
    out.push('### Checklist\n' + input.checklist.map((c) => `- [${c.state === 'done' ? 'x' : c.state === 'doing' ? '~' : ' '}] ${c.text}`).join('\n'))

  const texts = input.messages.filter((m) => (m.kind === 'text' || m.kind === 'error') && m.content.trim())
  const firstUser = texts.find((m) => m.role === 'user')
  if (firstUser) out.push(`### Original task\n${clip(firstUser.content, 1200)}`)
  const recent = texts.filter((m) => m !== firstUser).slice(-maxMessages)
  if (recent.length) {
    const skipped = texts.length - (firstUser ? 1 : 0) - recent.length
    const lines = recent.map((m) => `${m.kind === 'error' ? '(error) ' : ''}${who(m)}: ${clip(m.content, per)}`)
    out.push(`### History (last ${recent.length}${skipped > 0 ? `, ${skipped} older skipped` : ''})\n${lines.join('\n\n')}`)
  }
  const tools = input.messages.filter((m) => m.kind === 'tool_use')
  if (tools.length) {
    const changed = [...new Set(tools.map((m) => /^(?:Ändert|Edits) (.+)$/.exec(m.content)?.[1]).filter((x): x is string => !!x))]
    out.push(`### Tools so far\n${tools.length} calls${changed.length ? `; changed: ${changed.slice(0, 20).join(', ')}` : ''}`)
  }
  if (input.git) {
    const st = input.git.status.trim()
    const ds = input.git.diffStat.trim()
    out.push(`### Changed files in the working folder\n${st || ds ? '```\n' + clip([st && `$ git status --short\n${st}`, ds && `$ git diff --stat\n${ds}`].filter(Boolean).join('\n\n'), 2500) + '\n```' : 'No uncommitted changes.'}`)
  }
  const files = resultFileLines(input.messages)
  if (files.length) out.push(`### Result files of this thread\nAlready produced (paths relative to the working folder):\n${files.join('\n')}`)
  out.push('### Note\nYou are taking over this thread. First check the state in the working folder, then continue where it left off. Do not repeat completed steps.')

  let text = out.join('\n\n')
  if (text.length > maxChars) text = text.slice(0, maxChars) + '\n\n[… cut]'
  return text
}

/** Short addendum when switching back to an old session: what has happened with other harnesses in the meantime. */
export function buildCatchUpNote(from: HarnessId, messages: HandoverInput['messages'], max = 8): string {
  const texts = messages.filter((m) => (m.kind === 'text' || m.kind === 'error') && m.content.trim()).slice(-max)
  const files = resultFileLines(messages, 15)
  if (!texts.length && !files.length) return ''
  const filePart = files.length ? `\nNew result files:\n${files.join('\n')}` : ''
  return `[${PRODUCT_NAME}: In the meantime, ${HARNESS_LABELS[from]} has worked in this thread. Summary:]\n${texts.map((m) => `${who(m)}: ${clip(m.content, 500)}`).join('\n')}${filePart}\n[End of summary]`
}

function git(cwd: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    execFile('git', args, { cwd, timeout: 5000, maxBuffer: 512 * 1024 }, (err, stdout) => resolve(err ? null : String(stdout)))
  })
}

/** `git status --short` and `git diff --stat HEAD` in the work folder; null if no git. */
export async function gitChanges(cwd: string | null): Promise<HandoverInput['git']> {
  if (!cwd) return null
  const status = await git(cwd, ['status', '--short'])
  if (status === null) return null
  const diffStat = (await git(cwd, ['diff', '--stat', 'HEAD'])) ?? ''
  return { status, diffStat }
}
