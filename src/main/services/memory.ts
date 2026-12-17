// Memory, Zielbild und Projekt-Kontext, der automatisch in jeden Thread und den Koordinator geht.
import type { MemoryDoc } from '@shared/types'
import { HARNESS_LABELS, INBOX_PROJECT_ID, TASK_KIND_LABELS } from '@shared/types'
import { emitUi } from '../bus'
import { getRepo } from '../context'
import { pinnedContextSection } from '../projects/pins'

export function saveMemoryDoc(docId: string, content: string, author: string): MemoryDoc {
  const repo = getRepo()
  const doc = repo.saveDoc(docId, content, author)
  repo.addEvent('memory.saved', { docId, version: doc.version, author }, doc.projectId)
  emitUi({ type: 'memory.updated', projectId: doc.projectId, docId })
  return doc
}

export function createMemoryDoc(projectId: string | null, title: string, kind: MemoryDoc['kind'] = 'memory', content = '', author = 'user'): MemoryDoc {
  const repo = getRepo()
  const doc = repo.createDoc(projectId, title, kind, content || `# ${title}\n`, author)
  emitUi({ type: 'memory.updated', projectId, docId: doc.id })
  return doc
}

/** Schreibt die Routing-Regeln als lesbares Memory-Dokument "Routing" (Projekt). */
export function syncRoutingDoc(projectId: string): void {
  const repo = getRepo()
  const rules = repo.listRules(projectId).filter((r) => r.enabled)
  const lines = rules.map((r) => {
    const kind = TASK_KIND_LABELS[r.taskKind] ?? r.taskKind
    const fb = r.fallback.length ? `, Ausweich: ${r.fallback.map((h) => HARNESS_LABELS[h]).join(' → ')}` : ''
    const kw = r.match.keywords?.length ? ` (Stichwörter: ${r.match.keywords.join(', ')})` : ''
    const scope = r.projectId ? 'dieses Projekt' : 'alle Projekte'
    const src = r.source === 'user' ? 'von dir' : 'erkannt'
    return `- ${kind}${kw} → ${HARNESS_LABELS[r.harness]}${r.model ? ` (${r.model})` : ''}${fb} · ${scope} · ${src}`
  })
  const content = `# Routing\n\nWelche Harness wofür genommen wird. Wird automatisch aus den Regeln erzeugt.\n\n${lines.length ? lines.join('\n') : '_Noch keine Regeln. Standard: Claude Code._'}\n`
  const doc = repo.getDocBySlug(projectId, 'routing')
  if (doc) {
    if (doc.content !== content) saveMemoryDoc(doc.id, content, 'system')
  } else {
    createMemoryDoc(projectId, 'Routing', 'routing', content, 'system')
  }
}

/** Kontextblock für Threads und Koordinator: Anweisungen, Zielbild, Memory (Projekt + global). */
export function buildProjectContext(projectId: string, opts: { maxChars?: number } = {}): string {
  const repo = getRepo()
  const p = repo.getProject(projectId)
  if (!p) return ''
  const docs = repo.listDocs(projectId, true)
  // Bei „Ohne Projekt“ wäre p.path die Wurzel aller Chat-Ordner – der eigene Ordner steht im Thread-Kontext
  const parts: string[] = p.id === INBOX_PROJECT_ID ? [`# ${p.name}`] : [`# Projekt: ${p.name}`, `Arbeitsordner: ${p.path}`]
  if (p.instructions.trim()) parts.push(`## Projekt-Anweisungen\n${p.instructions.trim()}`)
  // Angeheftete Dateien vor den Dokumenten, damit sie beim Kürzen nicht als Erstes wegfallen
  const pins = pinnedContextSection(projectId)
  if (pins) parts.push(pins)
  const order = (d: MemoryDoc) => (d.kind === 'goal' ? 0 : d.kind === 'instructions' ? 1 : d.kind === 'memory' ? 2 : 3)
  for (const d of [...docs].sort((a, b) => order(a) - order(b))) {
    const scope = d.projectId ? '' : ' (konto-weit)'
    parts.push(`## ${d.title}${scope}\n${d.content.trim()}`)
  }
  let text = parts.join('\n\n')
  const max = opts.maxChars ?? 24000
  if (text.length > max) text = text.slice(0, max) + '\n\n[… gekürzt]'
  return text
}
