// Gemeinsame Werkzeug-Logik für den MCP-Server (Threads) und den Koordinator (In-Process-MCP).
// Ohne Electron, ohne Transport – testbar.
import type { DownloadFormat } from '@shared/download'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Artifact, ChecklistItem, ChecklistState, Decision, DecisionKind, DecisionOption, MemoryDoc } from '@shared/types'
import { emitUi } from '../bus'
import { getCtx, getRepo } from '../context'
import { postMessage, pushCoordinatorNote } from '../coordinator/chat'
import { newId } from '../db/db'
import { slugify } from '../db/repo'
import { answerDecision, createDecision, waitForDecision } from '../services/decisions'
import { buildProjectContext, saveMemoryDoc } from '../services/memory'
import type { PermissionCheck } from '@shared/api/phase2'
import { evaluateWithLevel } from '../permissions/levels'
import { effectivePermissions, permissionContext, rememberPermission, rememberPermissionGlobal } from '../permissions/store'
import { addVersionFromText, designDirOf, ensureVersions, listComments, readArtifactText, replyComment, resolveComment } from '../hub/library'
import { changeDesign, designCommentsText, designFilesFor, designSummaryText, readBoardHtml, readDesign, writeDesignFiles } from '../hub/design'
import type { DesignBoardInput, DesignChange, DesignMode, DesignNote } from '@shared/api/hub'
import { HARNESS_LABELS, INBOX_PROJECT_ID } from '@shared/types'
import { artifactLink } from '@shared/artifact-links'
import { PRODUCT_NAME } from '@shared/brand'
import { RUNTIME_MANIFEST_FILE } from '@shared/api/runtime'
import { ManifestError, manifestPathFor, readManifestFor, validateManifest } from '../runtime/manifest'
import { manifestFromClaude } from '../runtime/claude-import'
import { resolveConnector } from '../runtime/broker'
import { listConnectors } from '../hub/connectors'
import { inlineLocalAssets, missingAssetsMessage } from './inline-assets'
import { noteArtifactWork } from '../threads/artifact-activity'

export class ToolError extends Error {}

// ---------- Checkliste ----------
export function setThreadChecklist(threadId: string, items: Array<{ text: string; state?: ChecklistState }>): ChecklistItem[] {
  const repo = getRepo()
  const thread = repo.getThread(threadId)
  if (!thread) throw new ToolError(`Thread ${threadId} gibt es nicht`)
  const clean = items
    .map((i) => ({ text: String(i.text ?? '').trim(), state: (['todo', 'doing', 'done'].includes(i.state as string) ? i.state : 'todo') as ChecklistState }))
    .filter((i) => i.text)
  const list = repo.setChecklist(threadId, clean)
  const doing = list.find((i) => i.state === 'doing')
  const stepText = doing?.text ?? (list.length && list.every((i) => i.state === 'done') ? 'Alle Schritte erledigt' : (list.find((i) => i.state === 'todo')?.text ?? null))
  repo.updateThread(threadId, { stepText })
  emitUi({ type: 'checklist.updated', projectId: thread.projectId, threadId })
  emitUi({ type: 'thread.updated', projectId: thread.projectId, threadId })
  return list
}

// ---------- Memory ----------
export function readMemory(projectId: string, slug?: string): string {
  const repo = getRepo()
  if (!slug) {
    const docs = repo.listDocs(projectId, true)
    const index = docs.map((d) => `- ${d.slug}: ${d.title}${d.projectId ? '' : ' (konto-weit)'} · v${d.version}`).join('\n')
    return `${buildProjectContext(projectId)}\n\n## Dokumente (slug: Titel)\n${index}`
  }
  const doc = repo.getDocBySlug(projectId, slug) ?? repo.getDocBySlug(null, slug)
  if (!doc) throw new ToolError(`Kein Memory-Dokument „${slug}“. Ohne slug aufrufen, um alle zu sehen.`)
  return `# ${doc.title} (slug: ${doc.slug}, Version ${doc.version})\n\n${doc.content}`
}

export function writeMemory(projectId: string, slug: string, content: string, author: string, title?: string): MemoryDoc {
  const repo = getRepo()
  const s = slugify(slug)
  if (s === 'routing') throw new ToolError('Das Dokument „Routing“ wird aus den Regeln erzeugt. Regeln über routing_rule_save ändern.')
  const existing = repo.getDocBySlug(projectId, s)
  if (existing) return saveMemoryDoc(existing.id, content, author)
  const kind: MemoryDoc['kind'] = s === 'zielbild' ? 'goal' : 'memory'
  const doc = repo.createDoc(projectId, title?.trim() || slug, kind, content, author, s)
  repo.addEvent('memory.saved', { docId: doc.id, version: doc.version, author }, projectId)
  emitUi({ type: 'memory.updated', projectId, docId: doc.id })
  return doc
}

// ---------- Entscheidungen ----------
export interface DecisionInput {
  projectId: string
  threadId?: string | null
  question: string
  options: Array<string | { label: string; description?: string }>
  recommendation?: string | null
  kind?: DecisionKind
  meta?: Record<string, unknown>
}

export function openDecision(input: DecisionInput): Decision {
  const options: DecisionOption[] = input.options.map((o, i) => {
    const label = typeof o === 'string' ? o : o.label
    const description = typeof o === 'string' ? undefined : o.description
    const recommended = !!input.recommendation && label.trim().toLowerCase() === input.recommendation.trim().toLowerCase()
    return { id: `o${i + 1}`, label, ...(description ? { description } : {}), ...(recommended ? { recommended: true } : {}) }
  })
  const d = createDecision({
    projectId: input.projectId,
    threadId: input.threadId ?? null,
    kind: input.kind ?? 'choice',
    question: input.question,
    options,
    recommendation: input.recommendation ?? null,
    meta: input.meta
  })
  postMessage({
    projectId: input.projectId,
    threadId: input.threadId ?? null,
    role: input.threadId ? 'thread' : 'coordinator',
    kind: 'decision_card',
    content: input.question,
    meta: { decisionId: d.id }
  })
  return d
}

/** Übersetzt die gespeicherte Antwort (Options-ID oder Freitext) in lesbaren Text. */
export function answerLabel(d: Decision, answer: string): string {
  return d.options.find((o) => o.id === answer)?.label ?? answer
}

/** Nach der Antwort: Thread wieder auf „läuft“, wenn er nur auf diese Entscheidung gewartet hat. */
function resumeThreadStatus(d: Decision): void {
  // Abgebrochene Karte: der Lauf ist vorbei, nicht wieder auf „läuft“ setzen
  if (!d.threadId || d.status !== 'answered') return
  const repo = getRepo()
  const t = repo.getThread(d.threadId)
  if (t && t.status === 'needs_you' && repo.listThreadDecisions(t.id).every((x) => x.status !== 'open')) {
    repo.updateThread(t.id, { status: 'running' })
    emitUi({ type: 'thread.updated', projectId: t.projectId, threadId: t.id })
  }
}

export async function requestDecisionAndWait(input: DecisionInput, signal?: AbortSignal): Promise<{ decision: Decision; answer: string; label: string }> {
  const d = openDecision(input)
  const answer = await waitForDecision(d.id, signal)
  const fresh = getRepo().getDecision(d.id) ?? d
  resumeThreadStatus(fresh)
  return { decision: fresh, answer, label: answerLabel(fresh, answer) }
}

// ---------- Rechte-Anfragen (claude --permission-prompt-tool, OpenCode permission.asked) ----------
// Erst gegen die Projekt-Rechte prüfen (src/main/permissions): erlaubt → ohne Karte, abgelehnt → ohne Karte,
// sonst Entscheidungskarte. „Immer erlauben“ schreibt in die Projekt-Rechte.
export const PERMISSION_OPTIONS: DecisionOption[] = [
  { id: 'allow', label: 'Erlauben' },
  { id: 'allow_always', label: 'Immer erlauben in diesem Projekt' },
  { id: 'deny', label: 'Ablehnen' },
  { id: 'allow_always_global', label: 'Immer erlauben – überall' }
]

/** Beschriftung der „Immer“-Option: sagt genau, was in die Projekt-Rechte geschrieben wird. */
export function rememberLabel(remember: NonNullable<PermissionCheck['remember']>): string {
  switch (remember.kind) {
    case 'command':
      return `„${remember.value}“ in diesem Projekt immer erlauben`
    case 'dir':
      return `Ordner ${remember.value} in diesem Projekt erlauben`
    case 'tool':
      return `„${remember.value}“ in diesem Projekt immer erlauben`
    case 'network':
      return 'Netzwerk in diesem Projekt erlauben'
  }
}

/** Beschriftung der Option „überall“ (alle Projekte und Chats ohne Projekt). */
export function rememberGlobalLabel(remember: NonNullable<PermissionCheck['remember']>): string {
  switch (remember.kind) {
    case 'dir':
      return `Ordner ${remember.value} überall erlauben`
    default:
      return `„${remember.value}“ überall immer erlauben`
  }
}

/** Optionen der Rechtekarte: ohne „Immer“, wenn die Regel „immer fragen“ greift oder nichts Eindeutiges zu merken ist. */
export function permissionCardOptions(check: PermissionCheck): DecisionOption[] {
  const out: DecisionOption[] = [PERMISSION_OPTIONS[0]]
  if (check.canRemember && check.remember) {
    out.push({ id: 'allow_always', label: rememberLabel(check.remember) })
    if (check.remember.kind !== 'network') out.push({ id: 'allow_always_global', label: rememberGlobalLabel(check.remember) })
  }
  out.push(PERMISSION_OPTIONS[2])
  return out
}

/**
 * Offene Rechte-Anfragen je Thread und Art: kommt dieselbe Frage (gleiches Werkzeug, gleiches „Immer“-Ziel bzw. gleicher
 * Befehl) erneut, solange die Karte offen ist, wartet sie auf dieselbe Karte statt eine zweite zu öffnen.
 */
const pendingCards = new Map<string, Promise<{ chosen: string | null; label: string }>>()

/** @deprecated Früher „immer“ je Thread; gilt nicht mehr (Projekt-Rechte ersetzen das). Nur noch lesend für Altdaten. */
export function alwaysAllowedTools(threadId: string): string[] {
  return getRepo().getSetting<string[]>(`mcp.alwaysAllow.${threadId}`, [])
}

function summarizeToolInput(toolName: string, input: unknown): string {
  const i = (input ?? {}) as Record<string, unknown>
  if (typeof i.command === 'string') return i.command
  if (typeof i.file_path === 'string') return i.file_path
  if (typeof i.url === 'string') return i.url
  if (typeof i.path === 'string') return i.path
  const s = JSON.stringify(input)
  return s && s.length > 300 ? s.slice(0, 300) + '…' : (s ?? toolName)
}

export type PermissionAnswer = { behavior: 'allow'; updatedInput: Record<string, unknown> } | { behavior: 'deny'; message: string }

/**
 * Antwort im Format von `claude --permission-prompt-tool`: als Text-JSON
 * {"behavior":"allow","updatedInput":{…}} oder {"behavior":"deny","message":"…"}.
 */
export async function requestPermission(
  scope: { projectId: string; threadId: string | null },
  toolName: string,
  input: Record<string, unknown>,
  signal?: AbortSignal
): Promise<PermissionAnswer> {
  const repo = getRepo()
  const check = evaluateWithLevel(effectivePermissions(scope.projectId), permissionContext(scope.projectId, scope.threadId), toolName, input)
  const what = summarizeToolInput(toolName, input)
  if (check.verdict === 'allow') {
    repo.addEvent('permission.auto', { toolName, verdict: 'allow', reason: check.reason, what: what.slice(0, 300) }, scope.projectId, scope.threadId)
    return { behavior: 'allow', updatedInput: input }
  }
  if (check.verdict === 'deny') {
    repo.addEvent('permission.auto', { toolName, verdict: 'deny', reason: check.reason, what: what.slice(0, 300) }, scope.projectId, scope.threadId)
    return { behavior: 'deny', message: `${check.reason}. (Projekt-Rechte in ${PRODUCT_NAME})` }
  }
  // Nur exakt gleiche Anfragen teilen sich eine Karte (gleicher Thread, gleiches Werkzeug, gleicher Input) – sonst gäbe
  // ein „Erlauben“ einen Befehl frei, den der Nutzer nie gesehen hat (z. B. „git push --force“ hinter „git push“).
  // Ohne Thread wird nie zusammengeführt.
  const key = scope.threadId ? `${scope.projectId}|${scope.threadId}|${toolName}|${JSON.stringify(input)}` : null
  let card = key ? pendingCards.get(key) : undefined
  const own = !card
  if (!card) {
    card = askPermissionCard(scope, toolName, input, what, check, signal)
    if (key) {
      pendingCards.set(key, card)
      void card.finally(() => pendingCards.delete(key)).catch(() => {})
    }
  } else {
    repo.addEvent('permission.joined', { toolName, what: what.slice(0, 300) }, scope.projectId, scope.threadId)
  }
  // Wer sich an eine offene Karte hängt, bricht mit seinem eigenen Signal ab, nicht die Karte
  const { chosen, label } = own ? await card : await raceAbort(card, signal)
  if (chosen === 'allow' || chosen === 'allow_always' || chosen === 'allow_always_global') return { behavior: 'allow', updatedInput: input }
  return { behavior: 'deny', message: chosen === 'deny' ? 'Vom Nutzer abgelehnt.' : `Vom Nutzer abgelehnt: ${label}` }
}

/**
 * Nach einer Rechte-Änderung (Stufe, Heikel-Liste, Muster): offene Rechte-Karten neu prüfen. Wäre die Anfrage jetzt ohne
 * Rückfrage erlaubt (z. B. nach dem Wechsel auf „Frei“), wird die Karte mit „Erlauben“ beantwortet und der Lauf geht
 * weiter – sonst bliebe ein Thread an einer Frage hängen, die es mit den neuen Rechten gar nicht mehr gäbe.
 * Liefert die Anzahl der so beantworteten Karten.
 */
export function recheckOpenPermissionCards(projectId?: string): number {
  const repo = getRepo()
  const rows = repo.db
    .prepare(`SELECT id FROM decisions WHERE status = 'open' AND kind = 'permission'${projectId ? ' AND project_id = ?' : ''}`)
    .all(...(projectId ? [projectId] : [])) as { id: string }[]
  let n = 0
  for (const { id } of rows) {
    const d = repo.getDecision(id)
    const toolName = typeof d?.meta?.toolName === 'string' ? d.meta.toolName : null
    const input = d?.meta?.input && typeof d.meta.input === 'object' ? (d.meta.input as Record<string, unknown>) : null
    if (!d || !toolName || !input) continue
    try {
      const check = evaluateWithLevel(effectivePermissions(d.projectId), permissionContext(d.projectId, d.threadId), toolName, input)
      if (check.verdict !== 'allow') continue
      // „Erlauben“ ist immer die erste Option (o1), siehe permissionCardOptions
      answerDecision(d.id, d.options[0]?.id ?? 'o1')
      repo.addEvent('permission.auto', { toolName, verdict: 'allow', reason: `Nach Rechte-Änderung: ${check.reason}`, what: summarizeToolInput(toolName, input).slice(0, 300) }, d.projectId, d.threadId)
      n++
    } catch (err) {
      console.error('[rechte] Offene Karte nicht neu geprüft:', (err as Error).message)
    }
  }
  return n
}

function raceAbort<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p
  if (signal.aborted) return Promise.reject(new Error('Abgebrochen'))
  return new Promise<T>((res, rej) => {
    const onAbort = () => rej(new Error('Abgebrochen'))
    signal.addEventListener('abort', onAbort, { once: true })
    p.then(
      (v) => (signal.removeEventListener('abort', onAbort), res(v)),
      (e) => (signal.removeEventListener('abort', onAbort), rej(e))
    )
  })
}

/** Öffnet die Rechtekarte, wartet auf die Antwort und merkt „immer erlauben“. Liefert die gewählte Options-ID. */
async function askPermissionCard(
  scope: { projectId: string; threadId: string | null },
  toolName: string,
  input: Record<string, unknown>,
  what: string,
  check: PermissionCheck,
  signal?: AbortSignal
): Promise<{ chosen: string | null; label: string }> {
  const repo = getRepo()
  const thread = scope.threadId ? repo.getThread(scope.threadId) : null
  const who = thread ? `Thread „${thread.title}“` : 'Der Agent'
  const options = permissionCardOptions(check)
  const d = openDecision({
    projectId: scope.projectId,
    threadId: scope.threadId,
    kind: 'permission',
    question: `${who} möchte „${toolName}“ ausführen: ${what}`,
    options: options.map((o) => o.label),
    recommendation: null,
    meta: { toolName, input, reason: check.reason, remember: check.remember, sensitive: check.sensitive ?? null }
  })
  // openDecision vergibt o1..oN → über die Position auf sprechende IDs abbilden
  const answer = await waitForDecision(d.id, signal)
  const fresh = repo.getDecision(d.id) ?? d
  resumeThreadStatus(fresh)
  const idx = fresh.options.findIndex((o) => o.id === answer)
  const chosen = idx >= 0 ? options[idx]?.id : options.find((o) => o.label === answer || o.id === answer)?.id
  if ((chosen === 'allow_always' || chosen === 'allow_always_global') && check.remember) {
    try {
      if (chosen === 'allow_always_global') rememberPermissionGlobal(check.remember)
      else rememberPermission(scope.projectId, check.remember)
    } catch (err) {
      console.error('[rechte] Konnte „immer erlauben“ nicht speichern:', err)
    }
  }
  return { chosen: chosen ?? null, label: answerLabel(fresh, answer) }
}

// ---------- Nachricht an den Koordinator ----------
export function messageCoordinator(projectId: string, threadId: string, text: string): void {
  if (projectId === INBOX_PROJECT_ID) throw new Error('Dieser Chat gehört zu keinem Projekt und hat keinen Koordinator – antworte direkt im Chat.')
  const repo = getRepo()
  const thread = repo.getThread(threadId)
  const title = thread?.title ?? threadId
  postMessage({ projectId, threadId: null, role: 'thread', kind: 'text', content: text, meta: { threadId, threadTitle: title } })
  pushCoordinatorNote(projectId, `Nachricht von Thread „${title}“ (${threadId}): ${text}`)
}

// ---------- Artefakte ----------
function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function markdownPage(title: string, md: string): string {
  return `<!DOCTYPE html>
<html lang="de"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>body{font:15px/1.6 -apple-system,system-ui,sans-serif;max-width:760px;margin:40px auto;padding:0 20px;color:#1f1f1f}
pre{white-space:pre-wrap;word-wrap:break-word;font:inherit}</style></head>
<body><pre>${escapeHtml(md)}</pre></body></html>
`
}

/** Arbeitsordner, relativ zu dem eine Harness Pfade angibt: Arbeitskopie des Threads, sonst Projektordner */
function workRootOf(scope: { projectId: string; threadId: string | null }): string | null {
  const repo = getRepo()
  const t = scope.threadId ? repo.getThread(scope.threadId) : null
  return t?.worktreePath ?? repo.getProject(scope.projectId)?.path ?? null
}

/**
 * Lokale CSS-, Skript- und Bild-Verweise einbetten (src/main/mcp/inline-assets.ts). Nicht auflösbare bleiben stehen (sie
 * können auf Dateien im Artefakt-Ordner zeigen) und kommen als Hinweis in die Werkzeug-Antwort (assetWarnings → linkHint).
 */
export function selfContainedHtml(scope: { projectId: string; threadId: string | null }, html: string, what: string, missing?: string[]): string {
  const r = inlineLocalAssets(html, workRootOf(scope))
  if (r.missing.length && missing) missing.push(missingAssetsMessage(r.missing, what))
  return r.html
}

/** Hinweise zu nicht eingebetteten Dateien je Artefakt, bis linkHint sie in die Werkzeug-Antwort schreibt */
const assetWarnings = new Map<string, string[]>()
function rememberAssetWarnings(artifactId: string, warnings: string[]): void {
  if (warnings.length) assetWarnings.set(artifactId, warnings)
  else assetWarnings.delete(artifactId)
}

export function publishArtifact(scope: { projectId: string; threadId: string | null }, input: { title: string; html?: string; markdown?: string }): Artifact {
  if (!input.html && !input.markdown) throw new ToolError('html oder markdown angeben.')
  const warnings: string[] = []
  if (input.html) input = { ...input, html: selfContainedHtml(scope, input.html, 'Das HTML', warnings) }
  const repo = getRepo()
  const id = newId('art')
  rememberAssetWarnings(id, warnings)
  const rel = join(scope.projectId, id)
  const dir = join(getCtx().dataDir, 'artifacts', rel)
  mkdirSync(dir, { recursive: true })
  if (input.html) {
    writeFileSync(join(dir, 'index.html'), input.html)
  } else {
    writeFileSync(join(dir, 'index.md'), input.markdown!)
    writeFileSync(join(dir, 'index.html'), markdownPage(input.title, input.markdown!))
  }
  const art = repo.addArtifact({
    id,
    projectId: scope.projectId,
    threadId: scope.threadId,
    title: input.title,
    kind: input.html ? 'html' : 'markdown',
    path: join(rel, 'index.html')
  })
  repo.addEvent('artifact.published', { artifactId: art.id, title: art.title }, scope.projectId, scope.threadId)
  artifactCard(scope, art, art.title)
  return art
}

/**
 * Karte zu einem angelegten oder geänderten Artefakt: im Verlauf des Threads (Chats ohne Projekt eingeschlossen) und
 * wie bisher im Projekt-Chat. Mehrere Änderungen am selben Artefakt innerhalb einer Antwort ergeben eine Karte –
 * gibt es seit der letzten Nutzer-Nachricht schon eine, wird sie aktualisiert statt eine neue anzulegen.
 */
export function artifactCard(scope: { projectId: string; threadId: string | null }, a: Artifact, content: string): void {
  const repo = getRepo()
  if (scope.threadId) noteArtifactWork(scope.threadId)
  if (scope.threadId) upsertArtifactCard(scope.projectId, scope.threadId, 'thread', a.id, content, {})
  // „Ohne Projekt“ hat keinen Projekt-Chat
  if (scope.projectId === INBOX_PROJECT_ID) return
  const threadMeta = scope.threadId ? { threadId: scope.threadId, threadTitle: repo.getThread(scope.threadId)?.title } : {}
  upsertArtifactCard(scope.projectId, null, scope.threadId ? 'thread' : 'coordinator', a.id, content, threadMeta)
}

function upsertArtifactCard(
  projectId: string,
  threadId: string | null,
  role: 'thread' | 'coordinator',
  artifactId: string,
  content: string,
  extra: { threadId?: string; threadTitle?: string }
): void {
  const repo = getRepo()
  // Karte eines Threads im Projekt-Chat: Die Antwort beginnt mit der letzten Nutzer-Nachricht im Thread selbst
  const since = !threadId && extra.threadId ? repo.recentMessages(projectId, extra.threadId, 200).find((m) => m.role === 'user')?.createdAt : undefined
  for (const m of repo.recentMessages(projectId, threadId, 60)) {
    if (m.role === 'user') break
    if (since && m.createdAt < since) break
    // Im Projekt-Chat nur die Karte desselben Absenders (Thread bzw. Koordinator) zusammenfassen
    const sameSource = threadId ? true : (m.meta.threadId ?? null) === (extra.threadId ?? null)
    if (m.kind === 'artifact' && m.meta.artifactId === artifactId && sameSource) {
      const meta = { ...m.meta, ...extra, artifactId, changes: (typeof m.meta.changes === 'number' ? m.meta.changes : 1) + 1 }
      repo.updateMessage(m.id, { content, meta })
      emitUi({ type: 'message.created', projectId, threadId, message: { ...m, content, meta } })
      return
    }
  }
  postMessage({ projectId, threadId, role, kind: 'artifact', content, meta: { artifactId, changes: 1, ...extra } })
}

/** Artefakte des Projekts als kurze Liste für Harnesses (id, Titel, Art, Version). */
export function listArtifactsText(projectId: string): string {
  const arts = getRepo().listArtifacts(projectId)
  if (!arts.length) return 'Noch keine Artefakte in diesem Projekt.'
  return arts.map((a) => `${a.id} · ${a.title} · ${a.kind} · Version ${a.version}`).join('\n')
}

export function artifactOfProject(projectId: string, artifactId: string): void {
  const a = getRepo().getArtifact(artifactId)
  if (!a || a.projectId !== projectId) throw new ToolError(`Artefakt ${artifactId} gibt es in diesem Projekt nicht (artifact_list zeigt alle).`)
}

/** Exportiert ein Artefakt in den Ordner „Exporte“ des Projekts; Antwort mit dem absoluten Pfad (Threads arbeiten oft im Worktree). */
export async function exportArtifactForTool(projectId: string, artifactId: string, format?: DownloadFormat, version?: number): Promise<string> {
  artifactOfProject(projectId, artifactId)
  const { downloadToProjectFolder } = await import('../hub/download')
  const dest = await downloadToProjectFolder(artifactId, format, version)
  // Absoluter Pfad: Threads arbeiten oft in einem eigenen Worktree, der Ordner „Exporte“ liegt im Projektordner
  return `Exportiert nach ${dest} (Ordner „Exporte“ im Projektordner, nicht im Worktree)`
}

/** Quelltext einer Version (Markdown-Quelle bzw. HTML) – Grundlage für artifact_update. */
export function readArtifactForTool(projectId: string, artifactId: string, version?: number): string {
  artifactOfProject(projectId, artifactId)
  const a = getRepo().getArtifact(artifactId)!
  if (version === undefined && designDirOf(a.kind, a.path)) return designSummaryText(readDesign(artifactId))
  const t = readArtifactText(artifactId, version)
  return `# ${t.title} (${t.id}, Version ${t.version}, ${t.format})${t.truncated ? ' – gekürzt auf 1 MB' : ''}\n\n${t.text}`
}

/** Wer über ein Werkzeug eine Version anlegt: die Harness des Threads bzw. der Koordinator. */
function authorOf(scope: { threadId: string | null }): string {
  if (!scope.threadId) return 'Koordinator'
  const t = getRepo().getThread(scope.threadId)
  return t ? HARNESS_LABELS[t.harness] : 'Thread'
}

/** Neue Version eines bestehenden Artefakts aus HTML oder Markdown. */
export function updateArtifactForTool(
  scope: { projectId: string; threadId: string | null },
  artifactId: string,
  input: { html?: string; markdown?: string; note?: string }
): Artifact {
  artifactOfProject(scope.projectId, artifactId)
  if (!input.html && !input.markdown) throw new ToolError('html oder markdown angeben.')
  const warnings: string[] = []
  if (input.html) input = { ...input, html: selfContainedHtml(scope, input.html, 'Das HTML', warnings) }
  rememberAssetWarnings(artifactId, warnings)
  // Live-Seite: neues HTML behält die erklärten Fähigkeiten (gleiches Manifest, die Zustimmung gilt weiter)
  const live = input.html ? currentManifestText(artifactId) : null
  const a = addVersionFromText(artifactId, input, input.note, authorOf(scope), live ? { [RUNTIME_MANIFEST_FILE]: live } : {})
  // Karte wie bei artifact_publish: Rolle und Thread vom Aufrufer, nicht vom Ersteller des Artefakts
  artifactCard(scope, a, `${a.title} · Version ${a.version}`)
  return a
}

/** Manifest der aktuellen Version als Text (nur gültige), sonst null. */
function currentManifestText(artifactId: string): string | null {
  const a = getRepo().getArtifact(artifactId)
  if (!a || a.kind !== 'html') return null
  const main = join(getCtx().dataDir, 'artifacts', a.path)
  const m = readManifestFor(main)
  const p = manifestPathFor(main)
  return m && p && existsSync(p) ? readFileSync(p, 'utf8') : null
}

/** Lesend/ändernd je Werkzeug eines Connectors im Projekt (letzte Prüfung); null = Connector unbekannt */
function toolKindsOf(projectId: string, server: string): Record<string, boolean> | null {
  const conn = resolveConnector({ server, tools: [] }, projectId)
  if (!conn) return null
  const view = listConnectors().find((x) => x.id === conn.id)
  if (!view?.toolInfo?.length) return null
  return Object.fromEntries(view.toolInfo.map((t) => [t.name, !t.writes]))
}

/**
 * Live-Seite: neue Version mit Manifest (alraune.json) – erklärt, welche Connectors und Werkzeuge die Seite über
 * window.alraune.use('mcp') aufrufen darf. Ohne html bleibt der Inhalt der aktuellen Version. remove: true legt eine
 * Version ohne Manifest an (artifact_update behält das Manifest bei).
 */
export function declareArtifactForTool(
  scope: { projectId: string; threadId: string | null },
  artifactId: string,
  input: { capabilities?: unknown; claude_capabilities?: unknown; html?: string; note?: string; remove?: boolean }
): { artifact: Artifact; summary: string } {
  artifactOfProject(scope.projectId, artifactId)
  const a = getRepo().getArtifact(artifactId)!
  if (designDirOf(a.kind, a.path)) throw new ToolError(`„${a.title}“ ist ein Design mit mehreren Boards – Live-Fähigkeiten gibt es nur für einzelne HTML-Seiten.`)
  if (a.kind !== 'html') throw new ToolError(`„${a.title}“ ist keine HTML-Seite – Live-Fähigkeiten gibt es nur für HTML.`)
  let manifestText: string | null = null
  let summary = 'Fähigkeiten entfernt'
  let warnings: string[] = []
  if (!input.remove) {
    let m
    if (input.claude_capabilities !== undefined && input.capabilities !== undefined) throw new ToolError('Entweder capabilities oder claude_capabilities angeben, nicht beides.')
    try {
      // downloads: false heißt „nicht erklärt“
      if (input.claude_capabilities !== undefined) {
        const r = manifestFromClaude(input.claude_capabilities, (server) => toolKindsOf(scope.projectId, server))
        m = r.manifest
        warnings = r.warnings
      }
      const caps = input.capabilities && typeof input.capabilities === 'object' ? { ...(input.capabilities as Record<string, unknown>) } : input.capabilities
      if (caps && typeof caps === 'object' && (caps as Record<string, unknown>).downloads === false) delete (caps as Record<string, unknown>).downloads
      if (!m) m = validateManifest({ runtime: 1, capabilities: caps })
    } catch (e) {
      if (e instanceof ManifestError) throw new ToolError(`Manifest ungültig: ${e.message}`)
      throw e
    }
    manifestText = JSON.stringify(m, null, 2)
    summary = [
      ...(m.capabilities.mcp?.servers ?? []).map((x) => `${x.server}: ${x.tools.join(', ')}${x.write?.length ? ` (ändernd, mit Bestätigung: ${x.write.join(', ')})` : ''}`),
      ...(m.capabilities.store ? [`Speicher${Object.keys(m.capabilities.store.rules ?? {}).length ? ` mit Regeln für ${Object.keys(m.capabilities.store.rules ?? {}).join(', ')}` : ''}`] : []),
      ...(m.capabilities.downloads ? ['Dateien speichern'] : []),
      ...(m.capabilities.room ? ['Raum (Anwesenheit und Ereignisse)'] : []),
      ...(m.capabilities.ask ? ['kurze Antworten über die Harness der Person'] : [])
    ].join('; ')
    if (warnings.length) summary += `. Hinweise zur Übernahme: ${warnings.join(' · ')}`
  }
  let html = input.html
  if (!html) {
    const t = readArtifactText(artifactId)
    if (t.format !== 'html') throw new ToolError('Die aktuelle Version ist kein HTML – html mitgeben.')
    if (t.truncated) throw new ToolError('Die aktuelle Version ist größer als 1 MB – html vollständig mitgeben.')
    html = t.text
  }
  const art = asTool(() =>
    addVersionFromText(artifactId, { html }, input.note ?? (manifestText ? 'Live-Fähigkeiten erklärt' : 'Live-Fähigkeiten entfernt'), authorOf(scope), manifestText ? { [RUNTIME_MANIFEST_FILE]: manifestText } : {})
  )
  artifactCard(scope, art, `${art.title} · Version ${art.version}`)
  return { artifact: art, summary }
}

// ---------- Designs (mehrseitig: Boards wie Startseite, Login, Unterseiten) ----------

/** Hinweis an die Harness in der Werkzeug-Antwort: Verweis, den sie am Anfang ihrer Antwort als Link setzt. */
export function linkHint(a: { id: string; title: string }): string {
  const warn = assetWarnings.get(a.id)
  assetWarnings.delete(a.id)
  return `${warn ? `Achtung: ${warn.join(' ')} ` : ''}Verlinke das Ergebnis am Anfang deiner Antwort als Markdown-Link, genau so: [${a.title.replace(/[[\]]/g, '')}](${artifactLink(a.id)}) – der Nutzer öffnet es damit in ${PRODUCT_NAME}. Zeig ihm keine Kennungen.`
}

const asTool = <T>(fn: () => T): T => {
  try {
    return fn()
  } catch (e) {
    if (e instanceof ToolError) throw e
    throw new ToolError(e instanceof Error ? e.message : String(e))
  }
}

/** Neues Design; Version 1 liegt wie alle späteren in einem eigenen v1-Ordner (Gerätewechsel nimmt ihn so mit). */
export function createDesignForTool(scope: { projectId: string; threadId: string | null }, input: { title: string; boards: DesignBoardInput[]; mode?: DesignMode; notes?: DesignNote[] }): Artifact {
  const warnings: string[] = []
  const boards = input.boards.map((b) => ({ ...b, html: selfContainedHtml(scope, b.html, `Board „${b.name}“`, warnings) }))
  return asTool(() => {
    const { manifest, html } = designFilesFor(input.title, boards, input.mode, input.notes)
    const repo = getRepo()
    const id = newId('art')
    rememberAssetWarnings(id, warnings)
    const rel = join(scope.projectId, id, 'v1')
    writeDesignFiles(join(getCtx().dataDir, 'artifacts', rel), manifest, html)
    const art = repo.addArtifact({ id, projectId: scope.projectId, threadId: scope.threadId, title: manifest.title, kind: 'html', path: join(rel, 'index.html') })
    ensureVersions(art)
    repo.addEvent('artifact.published', { artifactId: art.id, title: art.title }, scope.projectId, scope.threadId)
    artifactCard(scope, art, art.title)
    return art
  })
}

export function readDesignForTool(projectId: string, artifactId: string, boardId?: string, version?: number): string {
  artifactOfProject(projectId, artifactId)
  return asTool(() => {
    if (!boardId) return designSummaryText(readDesign(artifactId, version))
    const html = readBoardHtml(artifactId, boardId, version)
    const cut = Buffer.byteLength(html) > 1024 * 1024
    return `# Board ${boardId} (Design ${artifactId})${cut ? ' – gekürzt auf 1 MB' : ''}\n\n${cut ? Buffer.from(html).subarray(0, 1024 * 1024).toString('utf8') : html}`
  })
}

export function designCommentsForTool(projectId: string, artifactId: string, all: boolean): string {
  artifactOfProject(projectId, artifactId)
  return asTool(() => designCommentsText(artifactId, all))
}

export function resolveDesignCommentForTool(projectId: string, artifactId: string, commentId: string, note: string): string {
  artifactOfProject(projectId, artifactId)
  return asTool(() => {
    const c = listComments(artifactId).find((x) => x.id === commentId && !x.parentId)
    if (!c) throw new ToolError(`Kommentar ${commentId} gehört nicht zu diesem Design (design_comments zeigt die offenen).`)
    if (!note.trim()) throw new ToolError('Bitte kurz notieren, was du geändert hast.')
    resolveComment(commentId, true, note)
    return `Kommentar ${commentId} ist erledigt.`
  })
}

/** Antwort der Harness im Faden eines Kommentars (Rückfrage, Stand, Begründung) */
export async function replyDesignCommentForTool(projectId: string, artifactId: string, commentId: string, body: string): Promise<string> {
  artifactOfProject(projectId, artifactId)
  const c = listComments(artifactId).find((x) => x.id === commentId && !x.parentId && !x.draft)
  if (!c) throw new ToolError(`Kommentar ${commentId} gehört nicht zu diesem Design (design_comments zeigt die offenen).`)
  if (!body.trim()) throw new ToolError('Antwort ist leer.')
  try {
    await replyComment(commentId, body.slice(0, 4000), 'harness')
  } catch (err) {
    throw new ToolError(err instanceof Error ? err.message : String(err))
  }
  return `Antwort an Kommentar ${commentId} gespeichert – der Nutzer sieht sie am Pin.`
}

export function changeDesignForTool(scope: { projectId: string; threadId: string | null }, artifactId: string, change: DesignChange, note?: string): { text: string } {
  artifactOfProject(scope.projectId, artifactId)
  const warnings: string[] = []
  change = {
    ...change,
    ...(change.setHtml ? { setHtml: change.setHtml.map((x) => ({ ...x, html: selfContainedHtml(scope, x.html, `Board ${x.id}`, warnings) })) } : {}),
    ...(change.add ? { add: change.add.map((b) => ({ ...b, html: selfContainedHtml(scope, b.html, `Board „${b.name}“`, warnings) })) } : {})
  }
  rememberAssetWarnings(artifactId, warnings)
  return asTool(() => {
    // Gesperrte Boards gehören dem Nutzer: Inhalt, Eigenschaften und Löschen bleiben der App vorbehalten
    const locked = new Set(readDesign(artifactId).manifest.boards.filter((b) => b.locked).map((b) => b.id))
    const lockedCover = readDesign(artifactId).manifest.boards.find((b) => b.locked && b.cover)
    const touched = [
      ...(change.setHtml ?? []).map((x) => x.id),
      ...(change.update ?? []).map((x) => x.id),
      ...(change.remove ?? []),
      // ein neues Vorschaubild nähme es dem gesperrten Board weg
      ...(lockedCover && (change.update ?? []).some((x) => x.cover === true) ? [lockedCover.id] : [])
    ].filter((id) => locked.has(id))
    if (touched.length)
      throw new ToolError(
        `Board ${[...new Set(touched)].join(', ')} ist gesperrt: der Nutzer hat es in der App gesperrt, damit es so bleibt. Nicht ändern, nicht löschen – bei Bedarf eine Kopie anlegen (duplicate) oder den Nutzer bitten, es zu entsperren.`
      )
    const { view, added } = changeDesign(artifactId, change, note, authorOf(scope))
    const a = getRepo().getArtifact(artifactId)!
    artifactCard(scope, a, `${a.title} · Version ${view.version}`)
    return { text: `Gespeichert: ${view.title} (${artifactId}) ist jetzt Version ${view.version}.${added.length ? ` Neue Boards: ${added.join(', ')}.` : ''} ${linkHint(a)}` }
  })
}
