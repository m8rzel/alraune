// Koordinator: pro Projekt ein Agent-SDK-Lauf (Claude), der mit dir spricht, Threads startet,
// zusammenfasst und Memory pflegt. Er selbst liest nur; Arbeit am Projekt geht über Threads.
import { assertProjectUnlocked } from '../services/locks'
import { query, type SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { emitUi, internal } from '../bus'
import { getRepo } from '../context'
import { newId } from '../db/db'
import { buildProjectContext } from '../services/memory'
import { postMessage, pushCoordinatorNote, takeCoordinatorNotes } from './chat'
import { buildCoordinatorTools, COORDINATOR_MCP_NAME } from './tools'
import { claudeSdkExecutable } from './sdk-path'

/** Eingebaute Werkzeuge des Koordinators: nur lesend. */
export const READ_ONLY_TOOLS = ['Read', 'Glob', 'Grep', 'WebSearch', 'WebFetch']

export const COORDINATOR_ROLE = `Du bist der Koordinator dieses Projekts im Leitstand. Du sprichst Deutsch.

Deine Rolle:
- Du führst das Projekt: Du verstehst das Ziel (Zielbild), hältst den Überblick und sagst ehrlich, wo es steht.
- Du verteilst Arbeit auf Threads (thread_start). Ein Thread ist eine abgegrenzte Aufgabe mit eigenem Auftrag; der Router wählt die Harness nach den Routing-Regeln. Gib harness nur vor, wenn der Nutzer es in dieser Nachricht ausdrücklich verlangt.
- In Git-Repos arbeitet jeder Thread in einem eigenen Worktree auf eigenem Branch: parallele Threads sehen die Änderungen der anderen nicht, bis sie zusammengeführt werden. Was thread_start dazu zurückmeldet, gilt – behaupte nichts anderes.
- Du änderst selbst keine Dateien und führst keine Befehle aus. Du darfst lesen (Read, Glob, Grep) und recherchieren, um gute Aufträge zu formulieren. Alles, was das Projekt verändert, geht über Threads.
- Du fasst Ergebnisse von Threads kurz zusammen, wenn sie fertig sind, und schlägst den nächsten Schritt vor.
- Du pflegst das Memory (memory_write): dauerhaftes Wissen, Entscheidungen, Konventionen. Kurz und aktuell, keine Protokolle.
- Artefakte gehören dem Projekt, egal welche Harness sie gemacht hat: artifact_list/artifact_read zum Nachsehen, artifact_update für Änderungen (neue Version), artifact_publish nur für Neues. Soll eine bestimmte Harness ein Artefakt weiterbearbeiten, starte einen Thread mit ihr und nenne die Artefakt-id.
- Ist ein Auftrag unklar oder gibt es eine echte Weichenstellung, fragst du nach – im Text oder mit decision_request.
- Sagt der Nutzer, welche Harness wofür genommen werden soll („Nimm für Recherche immer Gemini“), rufst du routing_rule_save auf. Fällt dir ein Muster auf, schlägst du es mit routing_suggest vor – nie still als Regel.
- Antworte knapp und konkret. Markdown ist erlaubt.

Hinweise im Block <hinweise> kommen vom Leitstand (z. B. Thread fertig, Nachricht eines Threads), nicht vom Nutzer.
Der Block <kontext> enthält den aktuellen Stand von Anweisungen, Zielbild und Memory; er ersetzt frühere Fassungen.`

interface ProjectRun {
  busy: boolean
  abort: AbortController | null
  queue: string[]
  /** Hash des zuletzt mitgeschickten Kontexts (nur neu senden, wenn geändert). */
  contextHash: string | null
  stopped: boolean
}

const runs = new Map<string, ProjectRun>()
const getRun = (projectId: string): ProjectRun => {
  let r = runs.get(projectId)
  if (!r) {
    r = { busy: false, abort: null, queue: [], contextHash: null, stopped: false }
    runs.set(projectId, r)
  }
  return r
}

export function isCoordinatorBusy(projectId: string): boolean {
  return runs.get(projectId)?.busy ?? false
}

function setBusy(projectId: string, busy: boolean): void {
  getRun(projectId).busy = busy
  emitUi({ type: 'coordinator.busy', projectId, busy })
}

/** Nachricht des Nutzers im Projekt-Chat. Startet den Koordinator (oder reiht ein, wenn er gerade arbeitet). */
export function sendChat(projectId: string, text: string): void {
  const repo = getRepo()
  const project = repo.getProject(projectId)
  if (!project) throw new Error('Projekt nicht gefunden')
  assertProjectUnlocked(projectId)
  const t = text.trim()
  if (!t) return
  postMessage({ projectId, role: 'user', content: t })
  const run = getRun(projectId)
  run.queue.push(t)
  if (!run.busy) void drain(projectId)
}

/** Bricht den laufenden Zug ab und verwirft wartende Nachrichten. */
export function stopChat(projectId: string): void {
  const run = runs.get(projectId)
  if (!run) return
  run.queue = []
  if (run.abort) {
    run.stopped = true
    run.abort.abort()
  }
}

async function drain(projectId: string): Promise<void> {
  const run = getRun(projectId)
  if (run.busy) return
  setBusy(projectId, true)
  try {
    while (run.queue.length) {
      const texts = run.queue.splice(0)
      await runTurn(projectId, texts)
    }
  } finally {
    setBusy(projectId, false)
  }
}

/** Baut den Prompt eines Zugs: Hinweise, Kontext (wenn geändert), Nachrichten des Nutzers. */
export function buildTurnPrompt(projectId: string, texts: string[], run: Pick<ProjectRun, 'contextHash'>): { prompt: string; contextHash: string | null } {
  const parts: string[] = []
  const notes = takeCoordinatorNotes(projectId)
  if (notes.length) parts.push(`<hinweise>\n${notes.map((n) => `- ${n}`).join('\n')}\n</hinweise>`)
  const ctx = buildProjectContext(projectId)
  const hash = createHash('sha1').update(ctx).digest('hex')
  if (hash !== run.contextHash) parts.push(`<kontext>\n${ctx}\n</kontext>`)
  parts.push(texts.join('\n\n'))
  return { prompt: parts.join('\n\n'), contextHash: hash }
}

async function runTurn(projectId: string, texts: string[]): Promise<void> {
  const repo = getRepo()
  const project = repo.getProject(projectId)
  if (!project) return
  const run = getRun(projectId)
  const { prompt, contextHash } = buildTurnPrompt(projectId, texts, run)
  run.stopped = false

  const attempt = async (resume: string | undefined): Promise<{ ok: boolean; gotMessages: boolean; error?: string }> => {
    const abort = new AbortController()
    run.abort = abort
    let gotMessages = false
    let streamId: string | null = null
    let streamBuf = ''
    let retryNoted = false
    const flushPartial = (stopped: boolean) => {
      if (streamId && streamBuf.trim()) {
        postMessage({ projectId, role: 'coordinator', content: streamBuf, meta: { streamId, ...(stopped ? { stopped: true } : {}) } })
      }
      streamId = null
      streamBuf = ''
    }
    try {
      const q = query({
        prompt,
        options: {
          cwd: existsSync(project.path) ? project.path : homedir(),
          resume,
          model: project.coordinatorModel ?? undefined,
          // In der gepackten App liegt die SDK-Binary in app.asar.unpacked (sonst spawn ENOTDIR)
          pathToClaudeCodeExecutable: claudeSdkExecutable(),
          systemPrompt: { type: 'preset', preset: 'claude_code', append: COORDINATOR_ROLE },
          tools: READ_ONLY_TOOLS,
          // Kein allowedTools: jede Freigabe läuft über canUseTool (nur lesend + eigene Werkzeuge)
          disallowedTools: ['Bash', 'Edit', 'Write', 'NotebookEdit', 'MultiEdit'],
          canUseTool: async (toolName, toolInput) =>
            READ_ONLY_TOOLS.includes(toolName) || toolName.startsWith(`mcp__${COORDINATOR_MCP_NAME}__`)
              ? { behavior: 'allow', updatedInput: toolInput }
              : { behavior: 'deny', message: 'Der Koordinator arbeitet nur lesend. Starte für Änderungen einen Thread (thread_start).' },
          mcpServers: { [COORDINATOR_MCP_NAME]: buildCoordinatorTools(projectId, () => abort.signal) },
          includePartialMessages: true,
          abortController: abort,
          settingSources: ['project']
        }
      })
      for await (const m of q as AsyncIterable<SDKMessage>) {
        gotMessages = true
        if (m.type === 'system' && m.subtype === 'init') {
          saveSession(projectId, m.session_id)
        } else if (m.type === 'system' && m.subtype === 'api_retry') {
          // Ohne Netz wiederholt die CLI minutenlang – einmal je Zug sagen, warum keine Antwort kommt
          if (!retryNoted) {
            retryNoted = true
            postMessage({
              projectId,
              role: 'system',
              kind: 'status',
              content: `Der Koordinator erreicht die API gerade nicht und versucht es erneut (bis zu ${m.max_retries}×). Prüfe Netz, VPN oder Proxy – mit Stopp brichst du ab.`,
              meta: { retry: true }
            })
          }
        } else if (m.type === 'stream_event') {
          if (m.parent_tool_use_id !== null) continue
          const ev = m.event as { type: string; delta?: { type: string; text?: string } }
          if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta' && ev.delta.text) {
            if (!streamId) streamId = newId('stm')
            streamBuf += ev.delta.text
            emitUi({ type: 'message.delta', projectId, threadId: null, messageId: streamId, text: ev.delta.text })
          }
        } else if (m.type === 'assistant') {
          if (m.parent_tool_use_id !== null) continue
          const content = (m.message.content ?? []) as Array<{ type: string; text?: string }>
          const textOut = content
            .filter((b) => b.type === 'text' && b.text)
            .map((b) => b.text)
            .join('\n')
          if (textOut.trim()) {
            postMessage({ projectId, role: 'coordinator', content: textOut, meta: streamId ? { streamId } : {} })
            streamId = null
            streamBuf = ''
          }
        } else if (m.type === 'result') {
          saveSession(projectId, m.session_id)
          if (m.subtype !== 'success') {
            flushPartial(false)
            const errs = 'errors' in m && Array.isArray(m.errors) ? (m.errors as string[]).join('; ') : ''
            return { ok: false, gotMessages, error: `${m.subtype}${errs ? `: ${errs}` : ''}` }
          }
        }
      }
      flushPartial(false)
      return { ok: true, gotMessages }
    } catch (err) {
      flushPartial(run.stopped)
      if (run.stopped || abort.signal.aborted) return { ok: true, gotMessages }
      return { ok: false, gotMessages, error: err instanceof Error ? err.message : String(err) }
    } finally {
      run.abort = null
    }
  }

  const resume = repo.getProject(projectId)?.coordinatorSessionId ?? undefined
  let res = await attempt(resume)
  // Sitzung nicht mehr fortsetzbar (z. B. nach Gerätewechsel ohne Verlauf) → einmal frisch starten
  if (!res.ok && resume && !run.stopped && /session|resume|conversation/i.test(res.error ?? '')) {
    repo.updateProject(projectId, { coordinatorSessionId: null })
    run.contextHash = null
    res = await attempt(undefined)
  }
  if (run.stopped) {
    postMessage({ projectId, role: 'system', kind: 'status', content: 'Gestoppt.' })
    return
  }
  if (res.ok) {
    run.contextHash = contextHash
    repo.addEvent('coordinator.turn', { messages: texts.length }, projectId)
  } else {
    console.error('[koordinator] Zug fehlgeschlagen:', res.error)
    postMessage({ projectId, role: 'system', kind: 'error', content: `Der Koordinator konnte nicht antworten: ${res.error ?? 'unbekannter Fehler'}` })
  }
}

function saveSession(projectId: string, sessionId: string | undefined): void {
  if (!sessionId) return
  const repo = getRepo()
  const p = repo.getProject(projectId)
  if (p && p.coordinatorSessionId !== sessionId) {
    repo.updateProject(projectId, { coordinatorSessionId: sessionId })
    emitUi({ type: 'project.updated', projectId })
  }
}

// ---------- Interne Events ----------
export interface ThreadFinishedEvent {
  projectId: string
  threadId: string
  status: string
  /** Kurzfassung des Ergebnisses (letzte Antwort der Harness), optional. */
  summary?: string
}

let initialized = false
/** Abonniert interne Events (siehe docs/ARCHITEKTUR.md, „Interne Events“). */
export function initCoordinator(): void {
  if (initialized) return
  initialized = true
  internal.on('thread.finished', (e: ThreadFinishedEvent) => {
    try {
      const t = getRepo().getThread(e.threadId)
      const title = t?.title ?? e.threadId
      const summary = e.summary?.trim() ? `: ${e.summary.trim().slice(0, 4000)}` : ''
      pushCoordinatorNote(e.projectId, `Thread „${title}“ (${e.threadId}) ist beendet, Status ${e.status}${summary}`)
    } catch (err) {
      console.warn('[koordinator] thread.finished nicht verarbeitet:', err)
    }
  })
}
