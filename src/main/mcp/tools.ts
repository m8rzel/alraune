// Shared tool logic for the MCP server (threads) and the coordinator (in-process MCP).
// Without Electron, without transport – testable.
import type { DownloadFormat } from '@shared/download'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Artifact, ChecklistItem, ChecklistState, Decision, DecisionKind, DecisionOption, MemoryDoc, Message } from '@shared/types'
import { foldText } from '@shared/thread-result'
import { emitUi } from '../bus'
import { getCtx, getRepo } from '../context'
import { postMessage, pushCoordinatorNote } from '../coordinator/chat'
import { isQueuedOrigin } from '../coordinator/turn-origin'
import { newId } from '../db/db'
import { slugify } from '../db/repo'
import type { PermissionCardView } from '@shared/permission-card'
import { fullQuestion, sameAnswer, type DecisionAsk } from '@shared/decision-card'
import { answerDecision, createDecision, waitForDecision } from '../services/decisions'
import { buildProjectContext, saveMemoryDoc } from '../services/memory'
import type { PermissionCheck } from '@shared/api/phase2'
import { guardToolCall } from '../permissions/kill-guard'
import { evaluateWithLevel } from '../permissions/levels'
import { isLocalSite } from '../browser/origins'
import { effectivePermissions, permissionContext, rememberPermission, rememberPermissionGlobal } from '../permissions/store'
import { isModelArtifact } from '../cad/models'
import { addVersionFromText, designDirOf, ensureVersions, getVersionPath, listComments, readArtifactText, replyComment, resolveComment } from '../hub/library'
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
import { connectorTitle } from '@shared/connector-accounts'
import { inlineLocalAssets, missingAssetsMessage } from './inline-assets'
import { noteArtifactWork } from '../threads/artifact-activity'
import { markdownPage } from '../hub/markdown-page'
import { belongsTo, piecesShownIn } from '../sync/pieces'
import { t } from '@shared/i18n'
import { ownTool, toolLabel } from '@shared/tool-labels'

export class ToolError extends Error {}

// ---------- Checklist ----------
export function setThreadChecklist(threadId: string, items: Array<{ text: string; state?: ChecklistState }>): ChecklistItem[] {
  const repo = getRepo()
  const thread = repo.getThread(threadId)
  if (!thread) throw new ToolError(`Thread ${threadId} does not exist`)
  const clean = items
    .map((i) => ({ text: String(i.text ?? '').trim(), state: (['todo', 'doing', 'done'].includes(i.state as string) ? i.state : 'todo') as ChecklistState }))
    .filter((i) => i.text)
  const list = repo.setChecklist(threadId, clean)
  const doing = list.find((i) => i.state === 'doing')
  const stepText = doing?.text ?? (list.length && list.every((i) => i.state === 'done') ? t('All steps done') : (list.find((i) => i.state === 'todo')?.text ?? null))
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
    const index = docs.map((d) => `- ${d.slug}: ${d.title}${d.projectId ? '' : ' (account-wide)'} · v${d.version}`).join('\n')
    return `${buildProjectContext(projectId)}\n\n## Documents (slug: title)\n${index}`
  }
  const doc = repo.getDocBySlug(projectId, slug) ?? repo.getDocBySlug(null, slug)
  if (!doc) throw new ToolError(`No memory document "${slug}". Call without slug to see all of them.`)
  return `# ${doc.title} (slug: ${doc.slug}, Version ${doc.version})\n\n${doc.content}`
}

export function writeMemory(projectId: string, slug: string, content: string, author: string, title?: string): MemoryDoc {
  const repo = getRepo()
  const s = slugify(slug)
  if (s === 'routing') throw new ToolError('The "Routing" document is generated from the rules. Change rules with routing_rule_save.')
  const existing = repo.getDocBySlug(projectId, s)
  if (existing) return saveMemoryDoc(existing.id, content, author)
  const kind: MemoryDoc['kind'] = s === 'zielbild' ? 'goal' : 'memory'
  const doc = repo.createDoc(projectId, title?.trim() || slug, kind, content, author, s)
  repo.addEvent('memory.saved', { docId: doc.id, version: doc.version, author }, projectId)
  emitUi({ type: 'memory.updated', projectId, docId: doc.id })
  return doc
}

// ---------- Decisions ----------
export interface DecisionInput {
  projectId: string
  threadId?: string | null
  question: string
  /** Question cards: what the user has to know, and what is folded away (shared/decision-card.ts). */
  explanation?: string
  background?: string
  options: Array<string | { label: string; description?: string }>
  recommendation?: string | null
  kind?: DecisionKind
  meta?: Record<string, unknown>
}

export function openDecision(input: DecisionInput): Decision {
  const options: DecisionOption[] = input.options.map((o, i) => {
    const label = typeof o === 'string' ? o : o.label
    const description = typeof o === 'string' ? undefined : o.description
    const recommended = !!input.recommendation?.trim() && sameAnswer(label, input.recommendation)
    return { id: `o${i + 1}`, label, ...(description ? { description } : {}), ...(recommended ? { recommended: true } : {}) }
  })
  // The recommended answer is marked itself. Any other recommendation belongs to the text: the phone app would send the
  // field `recommendation` as the answer.
  const advice = input.recommendation?.trim() && !options.some((o) => o.recommended) ? t('Recommendation: {text}', { text: input.recommendation.trim() }) : ''
  const add = (s: string | undefined) => [s?.trim(), advice].filter(Boolean).join('\n\n')
  const ask: DecisionAsk | null =
    input.explanation?.trim() || input.background?.trim()
      ? { question: input.question.trim(), ...(add(input.explanation) ? { explanation: add(input.explanation) } : {}), ...(input.background?.trim() ? { background: input.background.trim() } : {}) }
      : null
  const d = createDecision({
    projectId: input.projectId,
    threadId: input.threadId ?? null,
    kind: input.kind ?? 'choice',
    question: ask ? fullQuestion(ask) : advice ? add(input.question) : input.question,
    options,
    recommendation: null,
    meta: ask ? { ...input.meta, ask } : input.meta
  })
  postMessage({
    projectId: input.projectId,
    threadId: input.threadId ?? null,
    role: input.threadId ? 'thread' : 'coordinator',
    kind: 'decision_card',
    content: d.question,
    meta: { decisionId: d.id }
  })
  return d
}

/** Translates the stored answer (option ID or free text) into readable text. */
export function answerLabel(d: Decision, answer: string): string {
  return d.options.find((o) => o.id === answer)?.label ?? answer
}

/** After the answer: thread back to "running" if it was only waiting for this decision. */
function resumeThreadStatus(d: Decision): void {
  // Cancelled card: the run is over, don't set it back to "running"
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

// ---------- Permission requests (claude --permission-prompt-tool, OpenCode permission.asked) ----------
// First check against the project permissions (src/main/permissions): allowed → without a card, rejected → without a card,
// otherwise a decision card. "Always allow" writes into the project permissions.
export const PERMISSION_OPTIONS: DecisionOption[] = [
  { id: 'allow', label: 'Allow' },
  { id: 'allow_always', label: 'Always allow in this project' },
  { id: 'deny', label: 'Deny' },
  { id: 'allow_always_global', label: 'Always allow everywhere' }
]

/** PERMISSION_OPTIONS keeps the English source; this is what goes on a card (current language). */
function permissionOption(i: number): DecisionOption {
  const o = PERMISSION_OPTIONS[i]
  return { ...o, label: t(o.label) }
}

/** Label of the "Always" option: says exactly what is written into the project permissions. */
export function rememberLabel(remember: NonNullable<PermissionCheck['remember']>): string {
  switch (remember.kind) {
    case 'command':
      return t('Always allow “{value}” in this project', { value: remember.value })
    case 'dir':
      return t('Allow folder {value} in this project', { value: remember.value })
    case 'tool':
      return t('Always allow “{value}” in this project', { value: remember.value })
    case 'network':
      return t('Allow network access in this project')
  }
}

/** Label of the "everywhere" option (all projects and chats without a project). */
export function rememberGlobalLabel(remember: NonNullable<PermissionCheck['remember']>): string {
  switch (remember.kind) {
    case 'dir':
      return t('Allow folder {value} everywhere', { value: remember.value })
    default:
      return t('Always allow “{value}” everywhere', { value: remember.value })
  }
}

/** Options of the permission card: without "Always" if the rule "always ask" applies or there's nothing unambiguous to remember. */
export function permissionCardOptions(check: PermissionCheck): DecisionOption[] {
  const out: DecisionOption[] = [permissionOption(0)]
  if (check.canRemember && check.remember) {
    out.push({ id: 'allow_always', label: rememberLabel(check.remember) })
    if (check.remember.kind !== 'network') out.push({ id: 'allow_always_global', label: rememberGlobalLabel(check.remember) })
  }
  out.push(permissionOption(2))
  return out
}

/**
 * Open permission requests per thread and kind: if the same question (same tool, same "Always" target or same
 * command) comes again while the card is open, it waits on the same card instead of opening a second one.
 */
const pendingCards = new Map<string, Promise<{ chosen: string | null; label: string }>>()

/** @deprecated Formerly "always" per thread; no longer applies (project permissions replace it). Only read for legacy data. */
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
 * Answer in the format of `claude --permission-prompt-tool`: as text JSON
 * {"behavior":"allow","updatedInput":{…}} or {"behavior":"deny","message":"…"}.
 */
export async function requestPermission(
  scope: { projectId: string; threadId: string | null },
  toolName: string,
  input: Record<string, unknown>,
  signal?: AbortSignal
): Promise<PermissionAnswer> {
  const repo = getRepo()
  const ctx = permissionContext(scope.projectId, scope.threadId)
  const what = summarizeToolInput(toolName, input)
  // Ending processes by name or en masse: never, at no level and without a card
  const locked = guardToolCall(toolName, input, ctx.cwd, repo.getProject(scope.projectId)?.location !== 'local')
  if (locked) {
    repo.addEvent('permission.auto', { toolName, verdict: 'deny', reason: locked, what: what.slice(0, 300) }, scope.projectId, scope.threadId)
    return { behavior: 'deny', message: locked }
  }
  const check = evaluateWithLevel(effectivePermissions(scope.projectId), ctx, toolName, input)
  if (check.verdict === 'allow') {
    repo.addEvent('permission.auto', { toolName, verdict: 'allow', reason: check.reason, what: what.slice(0, 300) }, scope.projectId, scope.threadId)
    return { behavior: 'allow', updatedInput: input }
  }
  if (check.verdict === 'deny') {
    repo.addEvent('permission.auto', { toolName, verdict: 'deny', reason: check.reason, what: what.slice(0, 300) }, scope.projectId, scope.threadId)
    return { behavior: 'deny', message: `${check.reason}. (Project permissions in ${PRODUCT_NAME})` }
  }
  // Only exactly identical requests share a card (same thread, same tool, same input) – otherwise
  // an "Allow" would approve a command the user never saw (e.g. "git push --force" behind "git push").
  // Without a thread, nothing is ever merged.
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
  // Whoever attaches to an open card aborts with their own signal, not the card
  const { chosen, label } = own ? await card : await raceAbort(card, signal)
  if (chosen === 'allow' || chosen === 'allow_always' || chosen === 'allow_always_global') return { behavior: 'allow', updatedInput: input }
  return { behavior: 'deny', message: chosen === 'deny' ? 'Denied by the user.' : `Denied by the user: ${label}` }
}

/**
 * After a permission change (level, sensitive list, patterns): recheck open permission cards. If the request would now be
 * allowed without asking (e.g. after switching to "Frei"), the card is answered with "Allow" and the run
 * continues – otherwise a thread would hang on a question that wouldn't even exist with the new permissions.
 * Returns the number of cards answered this way.
 */
export function recheckOpenPermissionCards(projectId?: string): number {
  const repo = getRepo()
  const rows = repo.db
    .prepare(`SELECT id FROM decisions WHERE status = 'open' AND kind = 'permission'${projectId ? ' AND project_id = ?' : ''}`)
    .all(...(projectId ? [projectId] : [])) as { id: string }[]
  let n = 0
  for (const { id } of rows) {
    const d = repo.getDecision(id)
    if (d && typeof d.meta?.browserSite === 'string') {
      if (recheckBrowserCard(d)) n++
      continue
    }
    if (d && typeof d.meta?.simulator === 'string') {
      if (recheckSimulatorCard(d)) n++
      continue
    }
    const toolName = typeof d?.meta?.toolName === 'string' ? d.meta.toolName : null
    const input = d?.meta?.input && typeof d.meta.input === 'object' ? (d.meta.input as Record<string, unknown>) : null
    if (!d || !toolName || !input) continue
    try {
      const check = evaluateWithLevel(effectivePermissions(d.projectId), permissionContext(d.projectId, d.threadId), toolName, input)
      if (check.verdict !== 'allow') continue
      // "Allow" is always the first option (o1), see permissionCardOptions
      answerDecision(d.id, d.options[0]?.id ?? 'o1')
      repo.addEvent('permission.auto', { toolName, verdict: 'allow', reason: t('After a permissions change: {reason}', { reason: check.reason }), what: summarizeToolInput(toolName, input).slice(0, 300) }, d.projectId, d.threadId)
      n++
    } catch (err) {
      console.error('[rechte] Could not recheck open card:', (err as Error).message)
    }
  }
  return n
}

/** Card of the browser tools (website or form): answer with "Allow" if it would no longer be asked. */
function recheckBrowserCard(d: Decision): boolean {
  try {
    const p = effectivePermissions(d.projectId)
    const form = d.meta?.browserConfirm === true
    // A website the user denied before is only opened with their own answer
    if (d.meta?.deniedBefore === true || (p.network === 'deny' && !isLocalSite(String(d.meta?.browserSite))) || (form ? p.webForms : p.websites) !== 'allow') return false
    // The first option is always the one-time permission (o1), see siteOptions and confirmExtra
    answerDecision(d.id, d.options[0]?.id ?? 'o1')
    getRepo().addEvent('permission.auto', { toolName: form ? 'browser form' : 'browser_open', verdict: 'allow', reason: t('After a permissions change: {reason}', { reason: form ? t('Allow without asking') : t('Allow all websites') }), what: String(d.meta?.url ?? '').slice(0, 300) }, d.projectId, d.threadId)
    return true
  } catch (err) {
    console.error('[rechte] Could not recheck open card:', (err as Error).message)
    return false
  }
}

/** Card of the simulator tools: answer with "Allow" if it would no longer be asked. Never for a device started outside the app. */
function recheckSimulatorCard(d: Decision): boolean {
  try {
    const p = effectivePermissions(d.projectId)
    if (d.meta?.simulatorForeign !== false || p.network === 'deny' || p.simulators !== 'allow') return false
    // The first option is always the one-time permission (o1), see ensureDevice
    answerDecision(d.id, d.options[0]?.id ?? 'o1')
    getRepo().addEvent('permission.auto', { toolName: 'sim_open', verdict: 'allow', reason: t('After a permissions change: {reason}', { reason: t('Always allow') }), what: String((d.meta?.card as { title?: string } | undefined)?.title ?? '').slice(0, 300) }, d.projectId, d.threadId)
    return true
  } catch (err) {
    console.error('[rechte] Could not recheck open card:', (err as Error).message)
    return false
  }
}

function raceAbort<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p
  if (signal.aborted) return Promise.reject(new Error('Aborted'))
  return new Promise<T>((res, rej) => {
    const onAbort = () => rej(new Error('Aborted'))
    signal.addEventListener('abort', onAbort, { once: true })
    p.then(
      (v) => (signal.removeEventListener('abort', onAbort), res(v)),
      (e) => (signal.removeEventListener('abort', onAbort), rej(e))
    )
  })
}

/** Connector tool on the card: name the account ("gmail · Arbeit: send_mail"), otherwise unchanged. */
function withAccount(toolName: string): string {
  const [, server, tool] = /^mcp__(.+?)__(.+)$/.exec(toolName) ?? []
  const c = server ? listConnectors().find((x) => x.name === server && x.account) : undefined
  return c ? `${connectorTitle(c)}: ${tool}` : toolName
}

/** Short form of the request for the card (shared/permission-card.ts); the target is always complete. */
export function toolCard(toolName: string, input: Record<string, unknown>, shownTool: string, what: string): PermissionCardView {
  if (toolName === 'Bash' && typeof input.command === 'string') return { title: t('Run command'), target: what }
  if (['Edit', 'MultiEdit', 'Write'].includes(toolName) && typeof input.file_path === 'string') return { title: t('Change file'), target: what }
  return { title: t('Use “{tool}”', { tool: shownTool }), target: what }
}

/** Opens the permission card, waits for the answer and remembers "always allow". Returns the chosen option ID. */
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
  const options = permissionCardOptions(check)
  // The internal server name ("leitstand") doesn't belong on the card
  const shownTool = ownTool(toolName) ? toolLabel(toolName) : withAccount(toolName)
  const d = openDecision({
    projectId: scope.projectId,
    threadId: scope.threadId,
    kind: 'permission',
    question: thread ? t('Thread “{title}” wants to run “{tool}”: {what}', { title: thread.title, tool: shownTool, what }) : t('The agent wants to run “{tool}”: {what}', { tool: shownTool, what }),
    options: options.map((o) => o.label),
    recommendation: null,
    meta: { toolName, input, reason: check.reason, remember: check.remember, sensitive: check.sensitive ?? null, card: toolCard(toolName, input, shownTool, what) }
  })
  // openDecision assigns o1..oN → map to meaningful IDs via the position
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
      console.error('[rechte] Could not save "always allow":', err)
    }
  }
  return { chosen: chosen ?? null, label: answerLabel(fresh, answer) }
}

// ---------- Message to the coordinator ----------
export function messageCoordinator(projectId: string, threadId: string, note: { summary: string; text?: string; important?: boolean }): void {
  if (projectId === INBOX_PROJECT_ID) throw new Error('This chat belongs to no project and has no coordinator. Reply directly in the chat.')
  const repo = getRepo()
  const thread = repo.getThread(threadId)
  const title = thread?.title ?? threadId
  const text = note.text?.trim()
  const whole = text && text !== note.summary.trim() ? `${note.summary.trim()}\n\n${text}` : note.summary.trim()
  // The user reads the short version, the coordinator gets everything
  const { brief, details } = foldText(note.summary)
  const folded = details ? whole : whole === brief ? null : text
  postMessage({
    projectId,
    threadId: null,
    role: 'thread',
    kind: 'text',
    content: brief,
    meta: { threadId, threadTitle: title, ...(folded ? { details: folded } : {}), ...(note.important ? { important: true } : {}) }
  })
  pushCoordinatorNote(projectId, `Message from thread "${title}" (${threadId}): ${whole}`)
}

// ---------- Artifacts ----------
/** Work folder relative to which a harness specifies paths: the thread's working copy, otherwise the project folder */
function workRootOf(scope: { projectId: string; threadId: string | null }): string | null {
  const repo = getRepo()
  const t = scope.threadId ? repo.getThread(scope.threadId) : null
  return t?.worktreePath ?? repo.getProject(scope.projectId)?.path ?? null
}

/**
 * Embed local CSS, script and image references (src/main/mcp/inline-assets.ts). Unresolvable ones stay (they
 * may point to files in the artifact folder) and go as a notice into the tool answer (assetWarnings → linkHint).
 */
export function selfContainedHtml(scope: { projectId: string; threadId: string | null }, html: string, what: string, missing?: string[]): string {
  const r = inlineLocalAssets(html, workRootOf(scope))
  if (r.missing.length && missing) missing.push(missingAssetsMessage(r.missing, what))
  return r.html
}

/** Notices about non-embedded files per artifact, until linkHint writes them into the tool answer */
const assetWarnings = new Map<string, string[]>()
function rememberAssetWarnings(artifactId: string, warnings: string[]): void {
  if (warnings.length) assetWarnings.set(artifactId, warnings)
  else assetWarnings.delete(artifactId)
}

export function publishArtifact(
  scope: { projectId: string; threadId: string | null },
  input: { title: string; html?: string; markdown?: string; newArtifact?: boolean }
): Artifact {
  if (!input.html && !input.markdown) throw new ToolError('Pass html or markdown.')
  // Agents tend to create a new artifact where the user wanted a new version of the existing one: if this thread already
  // has pages, refuse and point to artifact_update (new_artifact: true only if the user explicitly wants another one).
  // Designs don't count – artifact_update must never overwrite them; they have their own guard (createDesignForTool)
  if (scope.threadId && !input.newArtifact) {
    const mine = threadArtifacts(scope.projectId, scope.threadId).filter((a) => !designDirOf(a.kind, a.path) && !isModelArtifact(a.kind, a.path))
    if (mine.length)
      throw new ToolError(
        `This thread already has ${mine.length === 1 ? 'an artifact' : `${mine.length} artifacts`}: ${namedArtifacts(mine)}. ` +
          'To change or extend one of them or to add another take on it, use artifact_update with its id (new version in the same artifact). ' +
          'Only if the user explicitly wants an additional, separate artifact: call artifact_publish again with new_artifact: true.'
      )
  }
  const warnings: string[] = []
  if (input.html) input = { ...input, html: selfContainedHtml(scope, input.html, 'The HTML', warnings) }
  return storeArtifact(scope, input, warnings)
}

function storeArtifact(scope: { projectId: string; threadId: string | null }, input: { title: string; html?: string; markdown?: string }, warnings: string[] = []): Artifact {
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
 * Card for a created or changed artifact: in the thread's history (chats without a project included) and
 * as before in the project chat. Several changes to the same artifact within one answer result in one card –
 * if there already is one since the last user message, it is updated instead of creating a new one.
 */
export function artifactCard(scope: { projectId: string; threadId: string | null }, a: Artifact, content: string): void {
  const repo = getRepo()
  if (scope.threadId) noteArtifactWork(scope.threadId)
  if (scope.threadId) upsertArtifactCard(scope.projectId, scope.threadId, 'thread', a.id, content, {})
  // "Ohne Projekt" has no project chat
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
  // What starts a new answer: in a thread a message from the user or the coordinator, in the project chat only the user's
  const asks = (m: Message, inThread: boolean) => m.kind === 'text' && (m.role === 'user' || (inThread && m.role === 'coordinator'))
  // Card of a thread in the project chat: the answer begins with the last task or follow-up in the thread itself
  const since = !threadId && extra.threadId ? repo.recentMessages(projectId, extra.threadId, 200).find((m) => asks(m, true))?.createdAt : undefined
  for (const m of repo.recentMessages(projectId, threadId, 200)) {
    // The user keeps writing in the project chat while a thread or the coordinator works: that does not start a new
    // answer. For a thread, `since` is the limit; for the coordinator, messages still waiting for their turn don't count.
    if (asks(m, !!threadId) && !since && !(!threadId && isQueuedOrigin(projectId, m.id))) break
    if (since && m.createdAt < since) break
    // In the project chat only merge the card of the same sender (thread or coordinator)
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

/** Artifacts of the project plus those I shared individually that are shown here (they live in their wrapper, sync/pieces.ts) */
function artifactsShownIn(projectId: string): Artifact[] {
  const repo = getRepo()
  const loose = piecesShownIn(repo, projectId, 'artifact', { ownOnly: true }).flatMap((x) => repo.listArtifacts(x.hull).filter((a) => a.id === x.itemId))
  return [...repo.listArtifacts(projectId), ...loose]
}

/** Artifacts of the project as a short list for harnesses (id, title, kind, version). */
export function listArtifactsText(projectId: string, withThread = false): string {
  const arts = artifactsShownIn(projectId)
  if (!arts.length) return 'No artifacts in this project yet.'
  // For the coordinator: which thread made it, so that changes go there
  const thread = (a: Artifact) => {
    const th = withThread && a.threadId ? getRepo().getThread(a.threadId) : null
    return th?.projectId === projectId ? ` · from thread ${th.id} "${th.title}"` : ''
  }
  return arts.map((a) => `${a.id} · ${a.title} · ${a.kind} · Version ${a.version}${thread(a)}`).join('\n')
}

/** Pages, Markdown and designs this thread created – including individually shared ones that are shown here */
function threadArtifacts(projectId: string, threadId: string): Artifact[] {
  return artifactsShownIn(projectId).filter((a) => a.threadId === threadId && (a.kind === 'html' || a.kind === 'markdown'))
}

const namedArtifacts = (arts: Artifact[]): string => arts.map((a) => `"${a.title}" (${a.id}, version ${a.version})`).join(', ')

export function artifactOfProject(projectId: string, artifactId: string): void {
  const a = getRepo().getArtifact(artifactId)
  if (!a || !belongsTo(getRepo(), 'artifact', a, projectId)) throw new ToolError(`Artifact ${artifactId} does not exist in this project (artifact_list shows all of them).`)
}

/** Exports an artifact into the project's "Exporte" folder; answer with the absolute path (threads often work in the worktree). */
export async function exportArtifactForTool(projectId: string, artifactId: string, format?: DownloadFormat, version?: number): Promise<string> {
  artifactOfProject(projectId, artifactId)
  const { downloadToProjectFolder } = await import('../hub/download')
  const dest = await downloadToProjectFolder(artifactId, format, version)
  // Absolute path: threads often work in their own worktree, the "Exporte" folder is in the project folder
  return `Exported to ${dest} (the "Exporte" folder in the project folder, not in the worktree)`
}

/** Source text of a version (Markdown source or HTML) – basis for artifact_update. */
export function readArtifactForTool(projectId: string, artifactId: string, version?: number): string {
  artifactOfProject(projectId, artifactId)
  const a = getRepo().getArtifact(artifactId)!
  if (version === undefined && designDirOf(a.kind, a.path)) return designSummaryText(readDesign(artifactId))
  if (isModelArtifact(a.kind, getVersionPath(a.id, version ?? a.version))) throw new ToolError(`"${a.title}" is a 3D model. Read its source and dimensions with model_read.`)
  const t = readArtifactText(artifactId, version)
  return `# ${t.title} (${t.id}, Version ${t.version}, ${t.format})${t.truncated ? ' (truncated to 1 MB)' : ''}\n\n${t.text}`
}

/** Who creates a version via a tool: the thread's harness or the coordinator. */
function authorOf(scope: { threadId: string | null }): string {
  if (!scope.threadId) return t('Coordinator')
  const th = getRepo().getThread(scope.threadId)
  return th ? HARNESS_LABELS[th.harness] : 'Thread'
}

/** New version of an existing artifact from HTML or Markdown. */
export function updateArtifactForTool(
  scope: { projectId: string; threadId: string | null },
  artifactId: string,
  input: { html?: string; markdown?: string; note?: string }
): Artifact {
  artifactOfProject(scope.projectId, artifactId)
  if (!input.html && !input.markdown) throw new ToolError('Pass html or markdown.')
  refuseModel(artifactId, 'Change it with model_update.')
  const warnings: string[] = []
  if (input.html) input = { ...input, html: selfContainedHtml(scope, input.html, 'The HTML', warnings) }
  rememberAssetWarnings(artifactId, warnings)
  // Live page: new HTML keeps the declared capabilities (same manifest, consent still applies)
  const live = input.html ? currentManifestText(artifactId) : null
  const a = addVersionFromText(artifactId, input, input.note, authorOf(scope), live ? { [RUNTIME_MANIFEST_FILE]: live } : {})
  // Card as with artifact_publish: role and thread from the caller, not from the artifact's creator
  artifactCard(scope, a, `${a.title} · Version ${a.version}`)
  return a
}

/** Manifest of the current version as text (only valid ones), otherwise null. */
function currentManifestText(artifactId: string): string | null {
  const a = getRepo().getArtifact(artifactId)
  if (!a || a.kind !== 'html') return null
  const main = join(getCtx().dataDir, 'artifacts', a.path)
  const m = readManifestFor(main)
  const p = manifestPathFor(main)
  return m && p && existsSync(p) ? readFileSync(p, 'utf8') : null
}

/** Read-only/writing per tool of a connector in the project (last check); null = connector unknown */
function toolKindsOf(projectId: string, server: string): Record<string, boolean> | null {
  const conn = resolveConnector({ server, tools: [] }, projectId)
  if (!conn) return null
  const view = listConnectors().find((x) => x.id === conn.id)
  if (!view?.toolInfo?.length) return null
  return Object.fromEntries(view.toolInfo.map((t) => [t.name, !t.writes]))
}

/**
 * Live page: new version with manifest (alraune.json) – declares which connectors and tools the page may call via
 * window.alraune.use('mcp'). Without html the content of the current version stays. remove: true creates a
 * version without manifest (artifact_update keeps the manifest).
 */
export function declareArtifactForTool(
  scope: { projectId: string; threadId: string | null },
  artifactId: string,
  input: { capabilities?: unknown; claude_capabilities?: unknown; html?: string; note?: string; remove?: boolean }
): { artifact: Artifact; summary: string } {
  artifactOfProject(scope.projectId, artifactId)
  const a = getRepo().getArtifact(artifactId)!
  if (designDirOf(a.kind, a.path)) throw new ToolError(`"${a.title}" is a design with several boards. Live capabilities are only available for single HTML pages.`)
  refuseModel(artifactId, 'Live capabilities are only available for normal HTML pages.')
  if (a.kind !== 'html') throw new ToolError(`"${a.title}" is not an HTML page. Live capabilities are only available for HTML.`)
  let manifestText: string | null = null
  let summary = 'Capabilities removed'
  let warnings: string[] = []
  if (!input.remove) {
    let m
    if (input.claude_capabilities !== undefined && input.capabilities !== undefined) throw new ToolError('Pass either capabilities or claude_capabilities, not both.')
    try {
      // downloads: false means "not declared"
      if (input.claude_capabilities !== undefined) {
        const r = manifestFromClaude(input.claude_capabilities, (server) => toolKindsOf(scope.projectId, server))
        m = r.manifest
        warnings = r.warnings
      }
      const caps = input.capabilities && typeof input.capabilities === 'object' ? { ...(input.capabilities as Record<string, unknown>) } : input.capabilities
      if (caps && typeof caps === 'object' && (caps as Record<string, unknown>).downloads === false) delete (caps as Record<string, unknown>).downloads
      if (!m) m = validateManifest({ runtime: 1, capabilities: caps })
    } catch (e) {
      if (e instanceof ManifestError) throw new ToolError(`Invalid manifest: ${e.message}`)
      throw e
    }
    manifestText = JSON.stringify(m, null, 2)
    summary = [
      ...(m.capabilities.mcp?.servers ?? []).map((x) => `${x.server}: ${x.tools.join(', ')}${x.write?.length ? ` (writes, with confirmation: ${x.write.join(', ')})` : ''}`),
      ...(m.capabilities.store ? [`Store${Object.keys(m.capabilities.store.rules ?? {}).length ? ` with rules for ${Object.keys(m.capabilities.store.rules ?? {}).join(', ')}` : ''}`] : []),
      ...(m.capabilities.downloads ? ['Save files'] : []),
      ...(m.capabilities.room ? ['Room (presence and events)'] : []),
      ...(m.capabilities.ask ? ["short answers through the person's harness"] : [])
    ].join('; ')
    if (warnings.length) summary += `. Notes on the import: ${warnings.join(' · ')}`
  }
  let html = input.html
  if (!html) {
    const t = readArtifactText(artifactId)
    if (t.format !== 'html') throw new ToolError('The current version is not HTML. Pass html.')
    if (t.truncated) throw new ToolError('The current version is larger than 1 MB. Pass the complete html.')
    html = t.text
  }
  const art = asTool(() =>
    addVersionFromText(artifactId, { html }, input.note ?? (manifestText ? t('Live capabilities declared') : t('Live capabilities removed')), authorOf(scope), manifestText ? { [RUNTIME_MANIFEST_FILE]: manifestText } : {})
  )
  artifactCard(scope, art, `${art.title} · Version ${art.version}`)
  return { artifact: art, summary }
}

// ---------- 3D models (src/main/cad; tools in model-tools.ts) ----------

function refuseModel(artifactId: string, instead: string): void {
  const a = getRepo().getArtifact(artifactId)
  if (a && isModelArtifact(a.kind, a.path)) throw new ToolError(`"${a.title}" is a 3D model. ${instead}`)
}

/** As in publishArtifact: a change belongs into the existing model. */
export function refuseSecondModel(scope: { projectId: string; threadId: string | null }): void {
  const mine = scope.threadId ? threadArtifacts(scope.projectId, scope.threadId).filter((a) => isModelArtifact(a.kind, a.path)) : []
  if (mine.length)
    throw new ToolError(
      `This thread already has ${mine.length === 1 ? 'a 3D model' : `${mine.length} 3D models`}: ${namedArtifacts(mine)}. Change it with model_update. ` +
        'Only if the user explicitly wants an additional, separate model: call model_create again with new_model: true.'
    )
}

export function publishModel(scope: { projectId: string; threadId: string | null }, title: string, html: string, another = false): Artifact {
  // Once more after the build: a second call may have finished in the meantime
  if (!another) refuseSecondModel(scope)
  return asTool(() => storeArtifact(scope, { title, html }))
}

export function saveModelVersion(scope: { projectId: string; threadId: string | null }, artifactId: string, html: string, note?: string): Artifact {
  return asTool(() => {
    const a = addVersionFromText(artifactId, { html }, note, authorOf(scope))
    artifactCard(scope, a, `${a.title} · Version ${a.version}`)
    return a
  })
}

// ---------- Designs (multi-page: boards like home page, login, subpages) ----------

/** Notice to the harness in the tool answer: reference it sets as a link at the start of its answer. */
export function linkHint(a: { id: string; title: string }): string {
  const warn = assetWarnings.get(a.id)
  assetWarnings.delete(a.id)
  return `${warn ? `Warning: ${warn.join(' ')} ` : ''}Link the result at the start of your reply as a Markdown link, exactly like this: [${a.title.replace(/[[\]]/g, '')}](${artifactLink(a.id)}). The user opens it in ${PRODUCT_NAME} with it. Do not show them any IDs.`
}

const asTool = <T>(fn: () => T): T => {
  try {
    return fn()
  } catch (e) {
    if (e instanceof ToolError) throw e
    throw new ToolError(e instanceof Error ? e.message : String(e))
  }
}

/** New design; version 1, like all later ones, is in its own v1 folder (device switch takes it along that way). */
export function createDesignForTool(scope: { projectId: string; threadId: string | null }, input: { title: string; boards: DesignBoardInput[]; mode?: DesignMode; notes?: DesignNote[]; newDesign?: boolean }): Artifact {
  // As in publishArtifact: changes, pages and variants belong into the existing design. Whiteboards are exempt (own tools,
  // several per thread are common) and don't count as a design either.
  if (scope.threadId && !input.newDesign && input.mode !== 'whiteboard') {
    const mine = threadArtifacts(scope.projectId, scope.threadId).filter((a) => designDirOf(a.kind, a.path) && readDesign(a.id).manifest.mode !== 'whiteboard')
    if (mine.length)
      throw new ToolError(
        `This thread already has ${mine.length === 1 ? 'a design' : `${mine.length} designs`}: ${namedArtifacts(mine)}. ` +
          'Changes, further pages and variants belong there: design_set_board (change a board), design_add_board (page or variant next to it), design_update (structure). ' +
          'Only if the user explicitly wants an additional, separate design: call design_create again with new_design: true.'
      )
  }
  const warnings: string[] = []
  const boards = input.boards.map((b) => ({ ...b, html: selfContainedHtml(scope, b.html, `Board "${b.name}"`, warnings) }))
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
    return `# Board ${boardId} (Design ${artifactId})${cut ? ' (truncated to 1 MB)' : ''}\n\n${cut ? Buffer.from(html).subarray(0, 1024 * 1024).toString('utf8') : html}`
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
    if (!c) throw new ToolError(`Comment ${commentId} does not belong to this design (design_comments shows the open ones).`)
    if (!note.trim()) throw new ToolError('Briefly note what you changed.')
    resolveComment(commentId, true, note)
    return `Comment ${commentId} is resolved.`
  })
}

/** The harness's answer in a comment's thread (question, status, reasoning) */
export async function replyDesignCommentForTool(projectId: string, artifactId: string, commentId: string, body: string): Promise<string> {
  artifactOfProject(projectId, artifactId)
  const c = listComments(artifactId).find((x) => x.id === commentId && !x.parentId && !x.draft)
  if (!c) throw new ToolError(`Comment ${commentId} does not belong to this design (design_comments shows the open ones).`)
  if (!body.trim()) throw new ToolError('Reply is empty.')
  try {
    await replyComment(commentId, body.slice(0, 4000), 'harness')
  } catch (err) {
    throw new ToolError(err instanceof Error ? err.message : String(err))
  }
  return `Reply to comment ${commentId} saved. The user sees it at the pin.`
}

export function changeDesignForTool(scope: { projectId: string; threadId: string | null }, artifactId: string, change: DesignChange, note?: string): { text: string } {
  artifactOfProject(scope.projectId, artifactId)
  const warnings: string[] = []
  change = {
    ...change,
    ...(change.setHtml ? { setHtml: change.setHtml.map((x) => ({ ...x, html: selfContainedHtml(scope, x.html, `Board ${x.id}`, warnings) })) } : {}),
    ...(change.add ? { add: change.add.map((b) => ({ ...b, html: selfContainedHtml(scope, b.html, `Board "${b.name}"`, warnings) })) } : {})
  }
  rememberAssetWarnings(artifactId, warnings)
  return asTool(() => {
    // Locked boards belong to the user: content, properties and deletion remain reserved to the app
    const locked = new Set(readDesign(artifactId).manifest.boards.filter((b) => b.locked).map((b) => b.id))
    const lockedCover = readDesign(artifactId).manifest.boards.find((b) => b.locked && b.cover)
    const touched = [
      ...(change.setHtml ?? []).map((x) => x.id),
      ...(change.update ?? []).map((x) => x.id),
      ...(change.remove ?? []),
      // a new thumbnail would take it away from the locked board
      ...(lockedCover && (change.update ?? []).some((x) => x.cover === true) ? [lockedCover.id] : [])
    ].filter((id) => locked.has(id))
    if (touched.length)
      throw new ToolError(
        `Board ${[...new Set(touched)].join(', ')} is locked: the user locked it in the app so it stays as it is. Do not change or delete it. If needed, make a copy (duplicate) or ask the user to unlock it.`
      )
    const { view, added } = changeDesign(artifactId, change, note, authorOf(scope))
    const a = getRepo().getArtifact(artifactId)!
    artifactCard(scope, a, `${a.title} · Version ${view.version}`)
    return { text: `Saved: ${view.title} (${artifactId}) is now version ${view.version}.${added.length ? ` New boards: ${added.join(', ')}.` : ''} ${linkHint(a)}` }
  })
}
