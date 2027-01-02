// Coordinator tools – independent of the harness. The local Leitstand MCP server offers them in the
// coordinator scope (?role=coordinator); this way every harness (Claude Code, Codex, Gemini, OpenCode, Grok) uses the same ones.
import { createHash } from 'node:crypto'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import type { HarnessId, Thread } from '@shared/types'
import { HARNESS_IDS, HARNESS_LABELS, TASK_KIND_LABELS } from '@shared/types'
import { HARNESS_EFFORTS } from '@shared/api/phase2'
import { getRepo } from '../context'
import { resolveDevice } from '../handoff/devices'
import { startOrAsk } from '../handoff/question'
import { listArtifactsText, readArtifactForTool, readMemory, setThreadChecklist, ToolError, exportArtifactForTool, writeMemory } from '../mcp/tools'
import { DOWNLOAD_FORMATS, type DownloadFormat } from '@shared/download'
import { recordRoutingDecision, recordRoutingFeedback, resolveRouting, saveRule, suggestRule } from '../routing/service'
import { ruleLabel } from '../routing/router'
import { isThreadActive, resumeThread, sendToThread, startThread, stopThread } from '../threads/manager'
import { assertProjectUnlocked, assertThreadUnlocked } from '../services/locks'
import { emitUi } from '../bus'
import { plainInline, plainTitle } from '@shared/notice-text'
import { noteThreadsSeen, postMessage } from './chat'
import { hasTurnOrigin, isBuddyTurn, noteRoutedThread } from './turn-origin'
import { attachedText, attachToProjectChat } from '../threads/result-files'
import { discardThread, mergeThread } from '../review/merge'
import { addAgentReaction, COORDINATOR_REACTOR, removeAgentReaction } from '../messages/reactions'
import { DECISION_CARD_RULES, DECISION_FIELDS, runDecisionRequest } from '../mcp/decision-tool'
import { designToolDefs } from '../mcp/design-tools'
import { COORDINATOR_MCP_TOOL_NAMES } from '../mcp/endpoint'
import { coordinatorScheduleToolDefs } from '../hub/schedule-tools'
import { t } from '@shared/i18n'
import { listSchedules } from '../hub/scheduler'

export const COORDINATOR_MCP_NAME = 'leitstand'

/** Answer of thread_message per delivery state (threads/manager sendToThread). */
const SEND_RESULT_TEXT: Record<'started' | 'step' | 'end', string> = {
  started: 'Message delivered.',
  step: 'Message arrives after the current step (the thread is working right now).',
  end: 'Message arrives after the run ends (the thread is working right now and cannot accept it before then).'
}

const USER_WORDS_HINT = 'When you pass on a message from the user: their words from this message, verbatim (the thread shows them in an expandable section)'

/** A tool in neutral form: name, description, zod fields, handler. */
export interface CoordinatorToolDef {
  name: string
  description: string
  inputSchema: z.ZodRawShape
  handler: (args: never, extra: { signal?: AbortSignal }) => Promise<CallToolResult>
}

function tool<S extends z.ZodRawShape>(
  name: string,
  description: string,
  inputSchema: S,
  handler: (args: z.infer<z.ZodObject<S>>, extra: { signal?: AbortSignal }) => Promise<CallToolResult>
): CoordinatorToolDef {
  return { name, description, inputSchema, handler: handler as CoordinatorToolDef['handler'] }
}

const text = (t: string): CallToolResult => ({ content: [{ type: 'text', text: t }] })
async function run(fn: () => Promise<CallToolResult> | CallToolResult): Promise<CallToolResult> {
  try {
    return await fn()
  } catch (err) {
    if (!(err instanceof ToolError)) console.error('[koordinator] Tool error:', err)
    return { content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }], isError: true }
  }
}

function threadOfProject(projectId: string, threadId: string) {
  const t = getRepo().getThread(threadId)
  if (!t || t.projectId !== projectId) throw new ToolError(`Thread ${threadId} does not belong to this project. thread_list shows all of them.`)
  return t
}

/** Fingerprint of the tool schemas: if it changes (Leitstand update), a resumed session still knows the old ones. */
let toolsSig: string | null = null
export function coordinatorToolsSignature(): string {
  if (toolsSig) return toolsSig
  try {
    const defs = coordinatorToolDefs('prj_signatur').map((d) => [d.name, d.description, z.toJSONSchema(z.object(d.inputSchema), { unrepresentable: 'any' })])
    toolsSig = createHash('sha1').update(JSON.stringify(defs)).digest('hex').slice(0, 16)
  } catch {
    toolsSig = 'unknown'
  }
  return toolsSig
}

/** Thread whose changes may be applied or discarded: ready for review, and the user has just written. */
function settleableThread(projectId: string, threadId: string): Thread {
  const th = threadOfProject(projectId, threadId)
  assertProjectUnlocked(projectId)
  assertThreadUnlocked(th.id)
  if (!hasTurnOrigin(projectId)) throw new ToolError('Only possible in reply to a message from the user.')
  // Spoken into the desk buddy: anyone at the desk could have done that
  if (isBuddyTurn(projectId)) throw new ToolError('This message came from the desk buddy. Applying and discarding has to be asked for in the app; tell the user.')
  if (isThreadActive(th.id) || th.status !== 'review') throw new ToolError(`Thread "${plainTitle(th.title)}" has no changes waiting for review (status ${th.status}).`)
  return th
}

/** The coordinator tools as a list (for the MCP server and for tests). signal: external abort if the call brings none of its own. */
export function coordinatorToolDefs(projectId: string, signal: () => AbortSignal | undefined = () => undefined): CoordinatorToolDef[] {
  return [
    tool(
      'thread_start',
      'Starts a thread (a task for a harness). For everything that takes longer than a quick answer (documents, designs, research, changes) and is a task of its own – also while other threads are working, they run side by side. Changes, additions and answers to a task a thread already has go through thread_message, and a failed thread_merge is never a reason for a new thread. The router picks the harness according to the routing rules, unless you specify harness explicitly (only if the user asks for it in this message). The prompt must be understandable on its own.',
      {
        title: z.string().min(1).describe('Short title, e.g. "Fix login bug"'),
        prompt: z.string().min(1).describe('Complete brief for the thread'),
        task_kind: z.string().optional().describe(`Task kind: ${Object.keys(TASK_KIND_LABELS).join(', ')}`),
        harness: z.enum(HARNESS_IDS).optional(),
        model: z.string().optional(),
        effort: z.string().optional().describe('Only if the user names an effort (low, medium, high …)'),
        user_words: z.string().optional().describe(USER_WORDS_HINT)
      },
      async (a) =>
        run(async () => {
          const res = await resolveRouting({ projectId, prompt: a.prompt, taskKind: a.task_kind, explicitHarness: a.harness, explicitModel: a.model, ruleModelForExplicit: true })
          const thread = await startThread({
            projectId,
            title: a.title,
            prompt: a.prompt,
            harness: res.harness,
            model: res.model ?? undefined,
            effort: a.effort?.trim() || undefined,
            taskKind: res.taskKind,
            routing: res,
            startedBy: 'coordinator',
            userWords: a.user_words
          })
          noteRoutedThread(projectId, { threadId: thread.id, title: thread.title, action: 'started' })
          // In case the thread manager didn't store the decision itself
          if (!getRepo().latestRoutingDecision(thread.id)) recordRoutingDecision(thread.id, projectId, res)
          postMessage({
            projectId,
            role: 'coordinator',
            kind: 'thread_card',
            content: thread.title,
            meta: { threadId: thread.id, harness: thread.harness, reason: res.reason }
          })
          const where = thread.branch
            ? ` Works in its own Git worktree on branch ${thread.branch} – separate from other threads until merged.`
            : thread.worktreePath
              ? ` Works directly in the project folder ${thread.worktreePath} (no Git worktree) – concurrent threads can get in each other's way there.`
              : ''
          return text(`Thread started: ${thread.id} "${thread.title}" with ${HARNESS_LABELS[thread.harness]}${thread.model ? ` (${thread.model})` : ''}. ${res.reason}.${where} It works on its own and reports when it is done: tell the user in one short sentence and end your turn.`)
        })
    ),
    tool(
      'thread_message',
      'Sends a message to a running or finished thread: a change, addition, correction or answer to its task. A working thread reads it during the run and adjusts. An independent new task does not belong in a thread that is still working – use thread_start for it. With harness, the thread switches harness from this message on (history and work state come along) – only if the user asks for it.',
      { thread_id: z.string(), text: z.string().min(1), harness: z.enum(HARNESS_IDS).optional(), user_words: z.string().optional().describe(USER_WORDS_HINT) },
      async (a) =>
        run(async () => {
          const t = threadOfProject(projectId, a.thread_id)
          const sw = a.harness && a.harness !== t.harness ? a.harness : undefined
          const r = await sendToThread(a.thread_id, a.text, { from: 'coordinator', userWords: a.user_words, ...(sw ? { harness: sw, switchMode: 'once' as const } : {}) })
          noteRoutedThread(projectId, { threadId: t.id, title: t.title, action: 'messaged' })
          if (sw) return text(`Message delivered, the thread now runs on ${HARNESS_LABELS[sw]}.`)
          return text(SEND_RESULT_TEXT[r.delivery])
        })
    ),
    tool(
      'thread_stop',
      'Stops a running thread (e.g. because it is heading in the wrong direction or the user asks for it). With reason, you give the reason in one short sentence; it is shown in the project chat. Continue with thread_resume.',
      { thread_id: z.string(), reason: z.string().optional().describe('Short reason, e.g. "heading in the wrong direction"') },
      async (a) =>
        run(async () => {
          const th = threadOfProject(projectId, a.thread_id)
          assertProjectUnlocked(projectId)
          assertThreadUnlocked(th.id)
          if (!isThreadActive(th.id) && !['running', 'queued', 'needs_you'].includes(th.status))
            throw new ToolError(`Thread "${plainTitle(th.title)}" is not running (status ${th.status}).`)
          const reason = plainInline(a.reason ?? '').slice(0, 200)
          await stopThread(th.id, { reason: reason ? t('by the coordinator: {reason}', { reason }) : t('by the coordinator') })
          // Quiet line in the project chat so the user sees who paused and why
          postMessage({ projectId, role: 'system', kind: 'status', content: reason ? t('Thread “{title}” stopped – {reason}', { title: plainTitle(th.title), reason }) : t('Thread “{title}” stopped', { title: plainTitle(th.title) }), meta: { threadId: th.id, stoppedBy: 'coordinator' } })
          return text(`Thread "${plainTitle(th.title)}" stopped. Continue with thread_resume.`)
        })
    ),
    tool(
      'thread_resume',
      'Resumes a stopped or failed thread. With note, you give it a hint (e.g. the correction); without note, it continues where it left off.',
      { thread_id: z.string(), note: z.string().optional() },
      async (a) =>
        run(async () => {
          const th = threadOfProject(projectId, a.thread_id)
          assertProjectUnlocked(projectId)
          assertThreadUnlocked(th.id)
          if (isThreadActive(th.id) || ['running', 'queued'].includes(th.status)) throw new ToolError(`Thread "${plainTitle(th.title)}" is already running – use thread_message for a correction.`)
          // Only paused or failed threads; done or waiting ones get a message (thread_message)
          if (!['stopped', 'failed'].includes(th.status))
            throw new ToolError(`Thread "${plainTitle(th.title)}" is not stopped (status ${th.status}) – use thread_message for a follow-up task.`)
          const note = a.note?.trim() || undefined
          await resumeThread(th.id, note, undefined, { by: 'coordinator' })
          // Quiet line in the project chat as when pausing; with a note, also the forwarding remark under the user message
          postMessage({ projectId, role: 'system', kind: 'status', content: t('Thread “{title}” resumed', { title: plainTitle(th.title) }), meta: { threadId: th.id, resumedBy: 'coordinator' } })
          if (note) noteRoutedThread(projectId, { threadId: th.id, title: th.title, action: 'messaged' })
          return text(`Thread "${plainTitle(th.title)}" is running again.`)
        })
    ),
    tool(
      'thread_rename',
      'Gives a thread a new, short title (plain text, no Markdown).',
      { thread_id: z.string(), title: z.string().min(1) },
      async (a) =>
        run(() => {
          const t = threadOfProject(projectId, a.thread_id)
          assertProjectUnlocked(projectId)
          assertThreadUnlocked(t.id)
          // As when creating: Markdown is dropped, whitespace is collapsed
          const title = plainInline(a.title).trim().slice(0, 120)
          if (!title) throw new ToolError('The new title is empty.')
          if (title === t.title) return text(`Title stays "${title}".`)
          const repo = getRepo()
          repo.updateThread(t.id, { title })
          repo.addEvent('thread.renamed', { from: t.title, to: title, by: 'coordinator' }, projectId, t.id)
          emitUi({ type: 'thread.updated', projectId, threadId: t.id })
          return text(`Thread renamed to "${title}".`)
        })
    ),
    tool(
      'thread_merge',
      "Applies a finished thread's changes to the project folder (one commit on its current branch, no push). Only when the user agrees to it in this message, e.g. \"yes\" to the question under the thread's result. On conflicts, or when files the thread changed also have uncommitted changes in the project folder, nothing is changed and you get the reason; other uncommitted files do not matter and stay as they are.",
      { thread_id: z.string() },
      async (a) =>
        run(async () => {
          const th = settleableThread(projectId, a.thread_id)
          const r = await mergeThread(th.id, 'squash')
          if (!r.ok) {
            const files = r.conflicts.length ? r.conflicts : (r.dirtyFiles ?? [])
            throw new ToolError(`Nothing applied: ${r.message}${files.length ? ` (${files.join(', ')})` : ''} Do not start a new thread for this.`)
          }
          return text(`Changes from "${plainTitle(th.title)}" applied. ${r.message}. The chat already shows a status line.`)
        })
    ),
    tool(
      'thread_discard',
      "Permanently deletes a finished thread's changes (its worktree and branch, including uncommitted work). Cannot be undone. Only when the user clearly says in this message that this thread's changes should be discarded; a plain \"no\" or \"not yet\" is not enough – then leave them in place.",
      { thread_id: z.string() },
      async (a) =>
        run(async () => {
          const th = settleableThread(projectId, a.thread_id)
          await discardThread(th.id)
          return text(`Changes from "${plainTitle(th.title)}" discarded. The chat already shows a status line.`)
        })
    ),
    tool(
      'thread_list',
      'Lists all threads of this project with status, harness, model, current step and work location (branch, worktree path). A thread\'s files are in its worktree – often not yet committed; read them with Read/Glob/Grep on the path.',
      {},
      async () =>
        run(() => {
          const list = getRepo().listThreads(projectId)
          if (!list.length) return text('No threads yet.')
          noteThreadsSeen(projectId, list.filter((t) => ['review', 'done', 'failed'].includes(t.status)).map((t) => t.id))
          return text(
            list
              .map((t) => {
                const where = [t.branch ? `branch ${t.branch}` : '', t.worktreePath ? `folder ${t.worktreePath}` : ''].filter(Boolean).join(', ')
                return `- ${t.id} "${t.title}" · ${t.status} · ${HARNESS_LABELS[t.harness]}${t.model ? ` (${t.model})` : ''}${t.stepText ? ` · step: ${t.stepText}` : ''}${where ? ` · ${where}` : ''}`
              })
              .join('\n')
          )
        })
    ),
    tool(
      'decision_request',
      `Asks the user with a decision card in the project chat and waits for the answer. Only for real forks in the road; ask simple questions directly in the text. ${DECISION_CARD_RULES}`,
      DECISION_FIELDS,
      async (a, extra) => run(async () => text(await runDecisionRequest({ projectId }, a, extra.signal ?? signal())))
    ),
    tool(
      'memory_read',
      'Reads project memory. Without slug: context and list of all documents; with slug: exactly this document.',
      { slug: z.string().optional() },
      async (a) => run(() => text(readMemory(projectId, a.slug || undefined)))
    ),
    tool(
      'memory_write',
      'Writes a memory document (entire new content, Markdown, versioned). For the vision use slug "zielbild", for general knowledge "memory".',
      { slug: z.string().min(1), content: z.string(), title: z.string().optional() },
      async (a) =>
        run(() => {
          const d = writeMemory(projectId, a.slug, a.content, 'coordinator', a.title)
          return text(`Saved: ${d.slug}, version ${d.version}.`)
        })
    ),
    tool(
      'message_react',
      'Reacts with an emoji to a message in the history (without message_id: the user\'s latest message). For messages that need no answer (thanks, ok, pure info), e.g. 👍 instead of a text reply. The app itself sets 👀/✅ on messages that were passed on.',
      { emoji: z.string().min(1).max(16), message_id: z.string().optional() },
      async (a) =>
        run(() => {
          addAgentReaction({ projectId, threadId: null }, a.emoji, COORDINATOR_REACTOR, a.message_id || undefined)
          return text(`Reaction ${a.emoji} added.`)
        })
    ),
    tool(
      'message_unreact',
      'Removes one of your own reactions (without message_id: from the most recent message that carries it).',
      { emoji: z.string().min(1).max(16), message_id: z.string().optional() },
      async (a) =>
        run(() => {
          const m = removeAgentReaction({ projectId, threadId: null }, a.emoji, COORDINATOR_REACTOR, a.message_id || undefined)
          return text(m ? `Reaction ${a.emoji} removed.` : `No reaction ${a.emoji} from you found.`)
        })
    ),
    tool('artifact_list', 'Lists the project\'s artifacts (id, title, kind, version, thread that made it) – no matter which harness created them.', {}, async () =>
      run(() => text(listArtifactsText(projectId, true)))
    ),
    tool(
      'artifact_read',
      'Reads the content of an artifact (HTML or Markdown source), the current version by default.',
      { artifact_id: z.string().min(1), version: z.number().int().positive().optional() },
      async (a) => run(() => text(readArtifactForTool(projectId, a.artifact_id, a.version)))
    ),
    tool(
      'result_attach',
      'Shows existing files from the project folder directly in this chat, e.g. when the user wants to see an image or a video: images large, videos with a player, other files as tiles. What a thread attaches appears here by itself – do not attach it again.',
      {
        paths: z.array(z.string().min(1)).min(1).max(50).describe('Paths: absolute or relative to the project folder'),
        note: z.string().max(500).optional().describe('Optional: one sentence on what the files are')
      },
      async (a) => run(async () => text(attachedText(await attachToProjectChat(projectId, a.paths, a.note))))
    ),
    tool(
      'artifact_export',
      'Saves an artifact as a file in the "Exporte" folder of the project folder: html (one standalone file), zip (everything with index.html and README), pdf, png (1×), png2x (double resolution), md (Markdown source) or original. Without format, the most complete one. Replies with the path.',
      { artifact_id: z.string().min(1), format: z.enum(DOWNLOAD_FORMATS as [DownloadFormat, ...DownloadFormat[]]).optional(), version: z.number().int().positive().optional() },
      async (a) => run(async () => text(await exportArtifactForTool(projectId, a.artifact_id, a.format, a.version)))
    ),
    // Without the tools that write whole pages (design_create, design_set_board …): that takes minutes and would block the
    // project chat, so it is a thread's work (prompt.ts, "Keep this chat free")
    ...designToolDefs({ projectId, threadId: null }).filter((d) => (COORDINATOR_MCP_TOOL_NAMES as readonly string[]).includes(d.name)),
    ...coordinatorScheduleToolDefs(projectId),
    tool(
      'checklist_set',
      'Sets a thread\'s checklist (replaces it entirely).',
      { thread_id: z.string(), items: z.array(z.object({ text: z.string().min(1), state: z.enum(['todo', 'doing', 'done']) })) },
      async (a) =>
        run(() => {
          threadOfProject(projectId, a.thread_id)
          const l = setThreadChecklist(a.thread_id, a.items)
          return text(`Checklist saved (${l.length} items).`)
        })
    ),
    tool(
      'routing_resolve',
      'Shows which harness the router would pick for a task (harness, model, fallback order, reasoning). Saves nothing.',
      { prompt: z.string().min(1), task_kind: z.string().optional() },
      async (a) =>
        run(async () => {
          const r = await resolveRouting({ projectId, prompt: a.prompt, taskKind: a.task_kind })
          return text(JSON.stringify(r, null, 2))
        })
    ),
    tool(
      'routing_rule_save',
      'Saves a routing rule "From you" when the user says which harness to use for what (e.g. "Always use Gemini for research"). Applies from the next thread on.',
      {
        task_kind: z.string().min(1).describe(`Task kind: ${Object.keys(TASK_KIND_LABELS).join(', ')}`),
        harness: z.enum(HARNESS_IDS),
        model: z.string().optional().describe('Only if the user names a model (e.g. "haiku", "gpt-5.5")'),
        effort: z.string().optional().describe('Only if the user names an effort (low, medium, high …)'),
        fallback: z.array(z.enum(HARNESS_IDS)).optional().describe('Fallback order'),
        scope: z.enum(['project', 'global']).default('project'),
        keywords: z.array(z.string()).optional().describe('Only if the user restricts the rule to certain keywords'),
        label: z.string().optional().describe('Only for restricted rules, a short name, e.g. "Data on the MacBook"; otherwise omit')
      },
      async (a) =>
        run(() => {
          const effort = a.effort?.trim() || null
          if (effort && !HARNESS_EFFORTS[a.harness as HarnessId].includes(effort))
            throw new ToolError(`Effort "${effort}" is not available for ${HARNESS_LABELS[a.harness as HarnessId]} (possible: ${HARNESS_EFFORTS[a.harness as HarnessId].join(', ') || 'none'})`)
          const rule = saveRule(
            {
              projectId: a.scope === 'global' ? null : projectId,
              taskKind: a.task_kind,
              harness: a.harness as HarnessId,
              model: a.model?.trim() || null,
              effort,
              fallback: (a.fallback ?? []) as HarnessId[],
              match: a.keywords?.length ? { keywords: a.keywords } : {},
              label: a.label ?? t(TASK_KIND_LABELS[a.task_kind] ?? a.task_kind),
              source: 'user',
              confidence: 1,
              enabled: true,
              createdBy: 'user'
            },
            'coordinator'
          )
          postMessage({
            projectId,
            role: 'coordinator',
            kind: 'routing_card',
            content: t('Routing saved: {rule}', { rule: `${t(TASK_KIND_LABELS[rule.taskKind] ?? rule.taskKind)}${rule.match.keywords?.length ? ` (${rule.match.keywords.join(', ')})` : ''} → ${HARNESS_LABELS[rule.harness]}${rule.model ? ` · ${rule.model}` : ''}` }),
            meta: { ruleId: rule.id, variant: 'saved' }
          })
          return text(`Rule saved (${rule.id}): ${ruleLabel(rule)} → ${HARNESS_LABELS[rule.harness]}${rule.model ? ` (model ${rule.model})` : ''}, ${rule.projectId ? 'this project' : 'all projects'}.`)
        })
    ),
    tool(
      'routing_suggest',
      'Suggests a routing rule when you notice a pattern (e.g. research with Gemini needs rework less often). The user must agree; a suggestion never silently becomes a rule.',
      {
        rule: z.object({
          task_kind: z.string().min(1),
          harness: z.enum(HARNESS_IDS),
          fallback: z.array(z.enum(HARNESS_IDS)).optional(),
          scope: z.enum(['project', 'global']).default('project'),
          keywords: z.array(z.string()).optional(),
          label: z.string().optional(),
          model: z.string().optional().describe('Only if the user names a model or the pattern depends on a model'),
          effort: z.string().optional().describe('Only if the user names an effort (low, medium, high …)')
        }),
        evidence: z.string().min(1).describe('Evidence in one sentence, e.g. "The last 4 research tasks with Gemini were accepted without rework."')
      },
      async (a) =>
        run(() => {
          const pid = a.rule.scope === 'global' ? null : projectId
          const effort = a.rule.effort?.trim() || null
          if (effort && !HARNESS_EFFORTS[a.rule.harness as HarnessId].includes(effort))
            throw new ToolError(`Effort "${effort}" is not available for ${HARNESS_LABELS[a.rule.harness as HarnessId]} (possible: ${HARNESS_EFFORTS[a.rule.harness as HarnessId].join(', ') || 'none'})`)
          const s = suggestRule(
            pid,
            {
              taskKind: a.rule.task_kind,
              harness: a.rule.harness as HarnessId,
              fallback: (a.rule.fallback ?? []) as HarnessId[],
              match: a.rule.keywords?.length ? { keywords: a.rule.keywords } : {},
              model: a.rule.model?.trim() || null,
              effort,
              projectId: pid,
              label: a.rule.label ?? t(TASK_KIND_LABELS[a.rule.task_kind] ?? a.rule.task_kind)
            },
            a.evidence,
            projectId
          )
          return text(`Suggestion created (${s.id}); it is waiting for the user's yes.`)
        })
    ),
    tool(
      'routing_feedback',
      'Reports a signal for a thread: success (result accepted without rework), rework (needed rework), limit (harness hit its limit), switch (switched to another harness, give harness).',
      { thread_id: z.string(), signal: z.enum(['success', 'rework', 'limit', 'switch']), harness: z.enum(HARNESS_IDS).optional(), note: z.string().optional() },
      async (a) =>
        run(() => {
          threadOfProject(projectId, a.thread_id)
          return text(recordRoutingFeedback(a.thread_id, a.signal, { harness: a.harness as HarnessId | undefined, note: a.note }))
        })
    ),
    tool(
      'handoff_start',
      'Moves this project to another device (device switch). device = name, part of the name (e.g. "Mac mini") or ID of the device; if the input is ambiguous, the reply lists the known devices. Only when the user explicitly asks for it. Scheduled tasks of the project: move_schedules true moves them along, false leaves them on this computer, paused. Set it only if the user has said so, otherwise leave it out: the user is then asked with a card. If something on the other device would be replaced, the user is asked with a card as well.',
      { device: z.string().min(1), move_schedules: z.boolean().optional() },
      async (a) =>
        run(async () => {
          const m = resolveDevice(getRepo().listDevices(), a.device)
          if ('error' in m) throw new ToolError(m.error)
          if ((await startOrAsk(projectId, m.device.id, { moveSchedules: a.move_schedules })) === 'asked')
            return text(`Nothing has been moved yet: the user has to decide something first (what happens to the scheduled tasks, or changes on ${m.device.name} that would be replaced). A question card in the project chat asks them, and only their answer on the card counts. You cannot confirm it. After their answer the switch continues by itself, possibly with a second card: do not call this tool again and end your turn with one short sentence.`)
          const paused = listSchedules(projectId).filter((x) => x.enabled).length
          return text(
            `Device switch to ${m.device.name} complete – the project now runs there and is locked here.` +
              (paused ? ` ${paused} scheduled task(s) stay on this computer, paused until the project is back. Tell the user; they can move them under Library › Scheduled tasks.` : '')
          )
        })
    )
  ]
}

/** Names of all coordinator tools (without prefix; per harness e.g. mcp__leitstand__thread_start or leitstand__thread_start). */
export { COORDINATOR_MCP_TOOL_NAMES as COORDINATOR_TOOL_NAMES } from '../mcp/endpoint'
