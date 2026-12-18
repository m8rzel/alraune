// Übergabe-Kontext beim Harness-Wechsel mitten im Thread (von Hand oder als Ausweich bei Limit).
// Deterministisch gekürzt, ohne LLM-Kosten. Die neue Harness bekommt keine fremde Sitzungs-ID, sondern diesen Text.
import { execFile } from 'node:child_process'
import type { ChecklistItem, HarnessId, Message } from '@shared/types'
import { HARNESS_LABELS } from '@shared/types'
import { PRODUCT_NAME } from '@shared/brand'

export interface HandoverInput {
  title: string
  from: HarnessId
  to: HarnessId
  /** Grund des Wechsels, z. B. „du hast umgestellt“ oder „Claude-Code-Limit bis 18:30“. */
  reason: string
  /** Zielbild des Projekts (Markdown), null = keins. */
  goal: string | null
  /** Titel der Memory-Dokumente (Inhalt steht schon im Projekt-Kontext). */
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
  if (m.role === 'user') return 'Nutzer'
  if (m.role === 'coordinator') return 'Koordinator'
  if (m.role === 'thread') {
    const h = typeof m.meta?.harness === 'string' ? (HARNESS_LABELS as Record<string, string>)[m.meta.harness] : null
    return h ? `Agent (${h})` : 'Agent'
  }
  return 'System'
}

/**
 * Ergebnis-Dateien des Threads (Nachrichten kind 'result_files'): Pfade relativ zum Arbeitsordner, neueste zuletzt,
 * ohne Doppelte. Die neue Harness weiß so, was schon erzeugt wurde, und kann darauf aufbauen.
 */
export function resultFileLines(messages: HandoverInput['messages'], max = 30): string[] {
  const seen = new Map<string, string>()
  for (const m of messages) {
    if (m.kind !== 'result_files') continue
    const meta = m.meta as { files?: { path: string; size?: number }[]; root?: string | null; location?: string } | undefined
    const root = meta?.root ? meta.root.replace(/\/+$/, '') + '/' : null
    const where = meta?.location && meta.location !== 'local' ? ` (auf ${meta.location.replace(/^ssh:/, '')})` : ''
    for (const f of meta?.files ?? []) {
      const shown = root && f.path.startsWith(root) ? f.path.slice(root.length) : f.path
      seen.delete(f.path)
      seen.set(f.path, `- ${shown}${where}`)
    }
  }
  const all = [...seen.values()]
  return all.length > max ? [...all.slice(-max), `- … und ${all.length - max} ältere`] : all
}

/** Baut den Übergabe-Text (Markdown). */
export function buildHandoverContext(input: HandoverInput, opts: HandoverOptions = {}): string {
  const maxMessages = opts.maxMessages ?? 12
  const per = opts.perMessageChars ?? 700
  const maxChars = opts.maxChars ?? 9000
  const out: string[] = [`### Übergabe von ${HARNESS_LABELS[input.from]} an ${HARNESS_LABELS[input.to]}`, `Thread: ${input.title}`, `Grund: ${input.reason}`]

  if (input.goal?.trim()) out.push(`### Zielbild\n${clip(input.goal, 1500)}`)
  if (input.memoryTitles.length) out.push(`### Projekt-Memory\nSteht vollständig im Projekt-Kontext oben: ${input.memoryTitles.join(', ')}.`)
  if (input.checklist.length)
    out.push('### Checkliste\n' + input.checklist.map((c) => `- [${c.state === 'done' ? 'x' : c.state === 'doing' ? '~' : ' '}] ${c.text}`).join('\n'))

  const texts = input.messages.filter((m) => (m.kind === 'text' || m.kind === 'error') && m.content.trim())
  const firstUser = texts.find((m) => m.role === 'user')
  if (firstUser) out.push(`### Ursprünglicher Auftrag\n${clip(firstUser.content, 1200)}`)
  const recent = texts.filter((m) => m !== firstUser).slice(-maxMessages)
  if (recent.length) {
    const skipped = texts.length - (firstUser ? 1 : 0) - recent.length
    const lines = recent.map((m) => `${m.kind === 'error' ? '(Fehler) ' : ''}${who(m)}: ${clip(m.content, per)}`)
    out.push(`### Verlauf (letzte ${recent.length}${skipped > 0 ? `, ${skipped} ältere ausgelassen` : ''})\n${lines.join('\n\n')}`)
  }
  const tools = input.messages.filter((m) => m.kind === 'tool_use')
  if (tools.length) {
    const changed = [...new Set(tools.map((m) => /^Ändert (.+)$/.exec(m.content)?.[1]).filter((x): x is string => !!x))]
    out.push(`### Werkzeuge bisher\n${tools.length} Aufrufe${changed.length ? `; geändert: ${changed.slice(0, 20).join(', ')}` : ''}`)
  }
  if (input.git) {
    const st = input.git.status.trim()
    const ds = input.git.diffStat.trim()
    out.push(`### Geänderte Dateien im Arbeitsordner\n${st || ds ? '```\n' + clip([st && `$ git status --short\n${st}`, ds && `$ git diff --stat\n${ds}`].filter(Boolean).join('\n\n'), 2500) + '\n```' : 'Keine uncommitteten Änderungen.'}`)
  }
  const files = resultFileLines(input.messages)
  if (files.length) out.push(`### Ergebnis-Dateien dieses Threads\nSchon erzeugt (Pfade relativ zum Arbeitsordner):\n${files.join('\n')}`)
  out.push('### Hinweis\nDu übernimmst diesen Thread. Prüfe zuerst den Stand im Arbeitsordner und mach dann dort weiter, wo aufgehört wurde. Wiederhole keine erledigten Schritte.')

  let text = out.join('\n\n')
  if (text.length > maxChars) text = text.slice(0, maxChars) + '\n\n[… gekürzt]'
  return text
}

/** Kurzer Nachtrag beim Zurückwechseln in eine alte Sitzung: was inzwischen bei anderen Harnesses passiert ist. */
export function buildCatchUpNote(from: HarnessId, messages: HandoverInput['messages'], max = 8): string {
  const texts = messages.filter((m) => (m.kind === 'text' || m.kind === 'error') && m.content.trim()).slice(-max)
  const files = resultFileLines(messages, 15)
  if (!texts.length && !files.length) return ''
  const filePart = files.length ? `\nNeue Ergebnis-Dateien:\n${files.join('\n')}` : ''
  return `[${PRODUCT_NAME}: Inzwischen hat ${HARNESS_LABELS[from]} in diesem Thread gearbeitet. Kurzfassung:]\n${texts.map((m) => `${who(m)}: ${clip(m.content, 500)}`).join('\n')}${filePart}\n[Ende der Kurzfassung]`
}

function git(cwd: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    execFile('git', args, { cwd, timeout: 5000, maxBuffer: 512 * 1024 }, (err, stdout) => resolve(err ? null : String(stdout)))
  })
}

/** `git status --short` und `git diff --stat HEAD` im Arbeitsordner; null, wenn kein Git. */
export async function gitChanges(cwd: string | null): Promise<HandoverInput['git']> {
  if (!cwd) return null
  const status = await git(cwd, ['status', '--short'])
  if (status === null) return null
  const diffStat = (await git(cwd, ['diff', '--stat', 'HEAD'])) ?? ''
  return { status, diffStat }
}
