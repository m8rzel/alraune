// Koordinator: pro Projekt ein Agent, der mit dir spricht, Threads startet, zusammenfasst und Memory pflegt.
// Er läuft mit jeder Harness über deren CLI-Adapter (wie Threads) und arbeitet ausschließlich über die Werkzeuge des
// lokalen Leitstand-MCP-Servers im Koordinator-Bezug. Selbst liest er nur; Arbeit am Projekt geht über Threads.
//
// Harness-Wechsel: Der Projekt-Chat bleibt. Gab es mit der neuen Harness schon eine Sitzung, wird sie fortgesetzt
// (mit Kurzfassung dessen, was inzwischen passiert ist); sonst startet eine neue Sitzung mit dem Verlauf als Übergabe.
import { neutralizeForeign } from '../sync/authorship'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { HarnessId, Message, Project } from '@shared/types'
import { HARNESS_IDS, HARNESS_LABELS } from '@shared/types'
import type { CoordinatorChoice } from '@shared/api/coordinator'
import { HARNESS_EFFORTS } from '@shared/api/phase2'
import { harnessPickability } from '@shared/harness-pick'
import { emitUi, internal } from '../bus'
import { getCtx, getRepo } from '../context'
import { newId, nowIso } from '../db/db'
import { cachedHarness, getAdapter } from '../harness/registry'
import type { HarnessEvent, HarnessRun, HarnessRunInput } from '../harness/types'
import { connectorProxyUrl, getMcpEndpoint } from '../mcp/endpoint'
import { coordinatorConnectors, setCoordinatorHarnessResolver } from '../hub/connectors'
import { activeSkills, setSkillsCoordinatorHarnessResolver, skillsContextNote } from '../hub/skills'
import { buildCatchUpNote } from '../routing/handover'
import { markHarnessLimited } from '../routing/availability'
import { buildProjectContext } from '../services/memory'
import { assertProjectUnlocked } from '../services/locks'
import { harnessPolicyBlock } from '../sync/harness-policy'
import { postMessage, pushCoordinatorNote, takeCoordinatorNotes } from './chat'
import { clearThreadWorking, settleRoutedReactions, takeReactionHints } from '../messages/reactions'
import { buildCoordinatorSystemContext } from './prompt'
import { beginTurnOrigin, clearQueuedOrigins, endTurnOrigin, queueTurnOrigin } from './turn-origin'
import { coordinatorToolsSignature } from './tools'
import { PRODUCT_NAME } from '@shared/brand'

export { COORDINATOR_ROLE } from './prompt'

/** Sitzungen des Koordinators je Harness (für Anzeige und Tests). */
export function coordinatorSessions(projectId: string): SessionMap {
  return loadSessions(projectId)
}

// ---------------------------------------------------------------------------------------------
// Einstellungen: Harness, Modell, Aufwand – je Projekt, sonst globaler Standard

export type { CoordinatorChoice }

const DEFAULT_KEY = 'coordinator.default'
const FALLBACK_CHOICE: CoordinatorChoice = { harness: 'claude-code', model: null, effort: null }
const sessionsKey = (projectId: string) => `coordinator.sessions.${projectId}`
const lastHarnessKey = (projectId: string) => `coordinator.lastHarness.${projectId}`

function validEffort(h: HarnessId, e: string | null | undefined): string | null {
  return e && HARNESS_EFFORTS[h].includes(e) ? e : null
}

function assertChoice(c: CoordinatorChoice): CoordinatorChoice {
  if (!HARNESS_IDS.includes(c.harness)) throw new Error(`Unbekannte Harness: ${c.harness}`)
  // Gesperrt ist nur, was wirklich nicht geht (laut letzter Erkennung nicht installiert oder nicht angemeldet)
  const pick = harnessPickability(c.harness, cachedHarness(c.harness))
  if (!pick.pickable) throw new Error(`${pick.reason}. ${pick.hint ?? ''}`.trim())
  const effort = c.effort?.trim() || null
  if (effort && !validEffort(c.harness, effort))
    throw new Error(`Aufwand „${effort}“ gibt es bei ${HARNESS_LABELS[c.harness]} nicht (möglich: ${HARNESS_EFFORTS[c.harness].join(', ') || 'keiner'})`)
  return { harness: c.harness, model: c.model?.trim() || null, effort }
}

/** Globaler Standard für Projekte ohne eigene Wahl. */
export function getCoordinatorDefault(): CoordinatorChoice {
  const raw = getRepo().getSetting<Partial<CoordinatorChoice> | null>(DEFAULT_KEY, null)
  if (!raw?.harness || !HARNESS_IDS.includes(raw.harness)) return { ...FALLBACK_CHOICE }
  return { harness: raw.harness, model: raw.model ?? null, effort: validEffort(raw.harness, raw.effort) }
}

export function setCoordinatorDefault(choice: CoordinatorChoice): CoordinatorChoice {
  const c = assertChoice(choice)
  getRepo().setSetting(DEFAULT_KEY, c)
  getRepo().addEvent('coordinator.default', { ...c })
  emitUi({ type: 'projects.changed' })
  return c
}

/** Wirksame Wahl eines Projekts: eigene Harness (mit eigenem Modell/Aufwand) oder der globale Standard. */
export function coordinatorChoiceFor(project: Pick<Project, 'coordinatorHarness' | 'coordinatorModel' | 'coordinatorEffort'>): CoordinatorChoice & { inherited: boolean } {
  if (project.coordinatorHarness && HARNESS_IDS.includes(project.coordinatorHarness))
    return { harness: project.coordinatorHarness, model: project.coordinatorModel, effort: validEffort(project.coordinatorHarness, project.coordinatorEffort), inherited: false }
  return { ...getCoordinatorDefault(), inherited: true }
}

/**
 * Koordinator eines Projekts einstellen. harness null = wieder dem globalen Standard folgen.
 * Ein Harness-Wechsel steht als Statuszeile im Chat; der Verlauf bleibt und geht beim nächsten Zug als Übergabe mit.
 */
export function setProjectCoordinator(projectId: string, choice: { harness: HarnessId | null; model?: string | null; effort?: string | null }): Project {
  const repo = getRepo()
  const project = repo.getProject(projectId)
  if (!project) throw new Error('Projekt nicht gefunden')
  const before = coordinatorChoiceFor(project)
  let patch: Partial<Project>
  if (choice.harness === null) patch = { coordinatorHarness: null, coordinatorModel: null, coordinatorEffort: null }
  else {
    const c = assertChoice({ harness: choice.harness, model: choice.model ?? null, effort: choice.effort ?? null })
    patch = { coordinatorHarness: c.harness, coordinatorModel: c.model, coordinatorEffort: c.effort }
  }
  const updated = repo.updateProject(projectId, patch)
  const after = coordinatorChoiceFor(updated)
  repo.addEvent('coordinator.choice', { harness: after.harness, model: after.model, effort: after.effort, inherited: after.inherited }, projectId)
  // Anderes Modell/andere Harness: ein vorgewärmter Prozess passt nicht mehr – gleich beenden statt einen Platz zu halten
  if (after.harness !== before.harness || after.model !== before.model || after.effort !== before.effort)
    void Promise.all(HARNESS_IDS.map((id) => getAdapter(id).discardWarm?.(`coordinator:${projectId}`))).catch(() => undefined)
  // Statuszeile nur, wenn es schon einen Verlauf gibt, der übergeben wird
  if (after.harness !== before.harness && repo.listMessages(projectId, null, 1).length) {
    const known = loadSessions(projectId)[after.harness]
    postMessage({
      projectId,
      role: 'system',
      kind: 'status',
      content: `Koordinator wechselt von ${HARNESS_LABELS[before.harness]} zu ${HARNESS_LABELS[after.harness]}. ${known ? 'Die frühere Sitzung wird mit einer Kurzfassung des Zwischenstands fortgesetzt.' : 'Der Verlauf dieses Chats geht beim nächsten Zug als Übergabe mit.'}`,
      meta: { coordinatorSwitch: true, from: before.harness, to: after.harness }
    })
  }
  emitUi({ type: 'project.updated', projectId })
  emitUi({ type: 'projects.changed' })
  return updated
}

// ---------------------------------------------------------------------------------------------
// Sitzungen je Harness

type SessionMap = Partial<Record<HarnessId, { sessionId: string; updatedAt: string }>>

function loadSessions(projectId: string): SessionMap {
  const repo = getRepo()
  const map = { ...repo.getSetting<SessionMap>(sessionsKey(projectId), {}) }
  // Bestand: bisher nur eine Claude-Sitzung am Projekt
  // Das Projektfeld zieht beim Gerätewechsel mit und gewinnt (die Einstellungen bleiben auf dem Gerät)
  const legacy = repo.getProject(projectId)?.coordinatorSessionId
  if (legacy && map['claude-code']?.sessionId !== legacy) map['claude-code'] = { sessionId: legacy, updatedAt: map['claude-code']?.updatedAt ?? repo.getProject(projectId)!.updatedAt }
  return map
}

function saveSession(projectId: string, harness: HarnessId, sessionId: string): void {
  const repo = getRepo()
  const map = loadSessions(projectId)
  map[harness] = { sessionId, updatedAt: nowIso() }
  repo.setSetting(toolsSigKey(projectId, harness), coordinatorToolsSignature())
  repo.setSetting(sessionsKey(projectId), map)
  // Projektfeld nur für Claude Code: der Gerätewechsel nimmt dessen Transkript mit (handoff/bundle.ts)
  if (harness === 'claude-code' && repo.getProject(projectId)?.coordinatorSessionId !== sessionId) {
    repo.updateProject(projectId, { coordinatorSessionId: sessionId })
    emitUi({ type: 'project.updated', projectId })
  }
}

function dropSession(projectId: string, harness: HarnessId): void {
  const repo = getRepo()
  const map = loadSessions(projectId)
  delete map[harness]
  repo.setSetting(sessionsKey(projectId), map)
  if (harness === 'claude-code') repo.updateProject(projectId, { coordinatorSessionId: null })
}

// ---------------------------------------------------------------------------------------------
// Verlauf als Übergabe

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)

/** Kurzfassung des Projekt-Chats für eine neue Sitzung (andere Harness oder verlorene Sitzung). */
export function buildCoordinatorHistory(messages: Message[], maxChars = 9000): string {
  const lines: string[] = []
  for (const m of messages) {
    if (!m.content.trim()) continue
    if (m.kind === 'text') {
      const who = m.role === 'user' ? 'Nutzer' : m.role === 'coordinator' ? 'Koordinator' : m.role === 'thread' ? 'Thread' : PRODUCT_NAME
      lines.push(`${who}: ${clip(m.content.trim(), 900)}`)
    } else if (m.kind === 'thread_card') lines.push(`(Thread gestartet) ${clip(m.content, 200)}${m.meta.threadId ? ` [${String(m.meta.threadId)}]` : ''}`)
    else if (m.kind === 'decision_card') lines.push(`(Entscheidung) ${clip(m.content, 300)}`)
    else if (m.kind === 'routing_card') lines.push(`(Routing) ${clip(m.content, 200)}`)
    else if (m.kind === 'error') lines.push(`(Fehler) ${clip(m.content, 300)}`)
  }
  let text = lines.join('\n')
  if (text.length > maxChars) text = '[… ältere Einträge gekürzt]\n' + text.slice(text.length - maxChars)
  return text
}

// ---------------------------------------------------------------------------------------------
// Lauf

interface ProjectRun {
  busy: boolean
  run: HarnessRun | null
  queue: string[]
  /** Hash des zuletzt mitgeschickten Kontexts (nur neu senden, wenn geändert) – gilt für die laufende Sitzung. */
  contextHash: string | null
  /** Harness, für die contextHash gilt. */
  contextHarness: HarnessId | null
  stopped: boolean
}

const runs = new Map<string, ProjectRun>()
const getRun = (projectId: string): ProjectRun => {
  let r = runs.get(projectId)
  if (!r) {
    r = { busy: false, run: null, queue: [], contextHash: null, contextHarness: null, stopped: false }
    runs.set(projectId, r)
  }
  return r
}

export function isCoordinatorBusy(projectId: string): boolean {
  return runs.get(projectId)?.busy ?? false
}

/** Für Tests: wartet, bis der Koordinator des Projekts fertig ist. */
export async function waitForCoordinatorIdle(projectId: string, timeoutMs = 20_000): Promise<void> {
  const t0 = Date.now()
  while (isCoordinatorBusy(projectId) && Date.now() - t0 < timeoutMs) await new Promise((r) => setTimeout(r, 10))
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
  const m = postMessage({ projectId, role: 'user', content: t })
  queueTurnOrigin(projectId, m.id)
  const run = getRun(projectId)
  run.queue.push(t)
  if (!run.busy) void drain(projectId)
}

/** Bricht den laufenden Zug ab und verwirft wartende Nachrichten. */
export function stopChat(projectId: string): void {
  const run = runs.get(projectId)
  if (!run) return
  run.queue = []
  clearQueuedOrigins(projectId)
  if (run.run) {
    run.stopped = true
    void run.run.stop().catch(() => undefined)
  }
}

async function drain(projectId: string): Promise<void> {
  const run = getRun(projectId)
  if (run.busy) return
  setBusy(projectId, true)
  try {
    while (run.queue.length) {
      const texts = run.queue.splice(0)
      // Herkunft des Zugs: thread_start/thread_message vermerken an dieser Nutzer-Nachricht, wohin sie ging
      beginTurnOrigin(projectId)
      try {
        await runTurn(projectId, texts)
      } catch (err) {
        console.error('[koordinator] Zug fehlgeschlagen:', err)
        postMessage({ projectId, role: 'system', kind: 'error', content: `Der Koordinator konnte nicht antworten: ${(err as Error).message}` })
      } finally {
        endTurnOrigin(projectId)
      }
    }
  } finally {
    setBusy(projectId, false)
  }
  // Nächster Zug startet ohne Wartezeit (Fehler beim Vorwärmen sind egal: der Zug startet dann normal)
  try {
    prewarmChat(projectId)
  } catch (err) {
    console.warn('[koordinator] Vorwärmen fehlgeschlagen:', (err as Error).message)
  }
}

/** Baut den Prompt eines Zugs: Hinweise, Kontext (wenn geändert), Nachrichten des Nutzers. */
export function buildTurnPrompt(projectId: string, texts: string[], run: Pick<ProjectRun, 'contextHash'>): { prompt: string; contextHash: string | null } {
  const parts: string[] = []
  const notes = [...takeCoordinatorNotes(projectId), ...takeReactionHints(projectId, null)]
  if (notes.length) parts.push(`<hinweise>\n${notes.map((n) => `- ${n}`).join('\n')}\n</hinweise>`)
  const ctx = buildProjectContext(projectId)
  const hash = createHash('sha1').update(ctx).digest('hex')
  if (hash !== run.contextHash) parts.push(`<kontext>\n${ctx}\n</kontext>`)
  parts.push(texts.join('\n\n'))
  return { prompt: parts.join('\n\n'), contextHash: hash }
}

interface TurnPlan {
  resumeSessionId: string | null
  /** Vorangestellte Kurzfassung (Rückkehr zu einer früheren Sitzung nach einem Wechsel). */
  catchUp: string | null
  /** Verlauf als Übergabe (neue Sitzung). */
  history: string | null
}

const toolsSigKey = (projectId: string, harness: HarnessId) => `coordinator.toolsSig.${projectId}.${harness}`

/** Wie startet der Zug mit dieser Harness: Sitzung fortsetzen (ggf. mit Kurzfassung) oder neu mit Übergabe? */
function planTurn(projectId: string, harness: HarnessId, pending: string[]): TurnPlan {
  const repo = getRepo()
  const sessions = loadSessions(projectId)
  const last = repo.getSetting<HarnessId | null>(lastHarnessKey(projectId), null)
  // Die gerade gesendeten Nachrichten sind der Auftrag selbst, nicht Teil des Verlaufs (die jüngsten passenden entfernen)
  const history = neutralizeForeign(repo.listMessages(projectId, null, 100_000))
  const open = [...pending]
  for (let i = history.length - 1; i >= 0 && open.length; i--) {
    const m = history[i]
    const k = m.role === 'user' ? open.lastIndexOf(m.content) : -1
    if (k >= 0) {
      open.splice(k, 1)
      history.splice(i, 1)
    }
  }
  // Werkzeuge seit dieser Sitzung geändert (Leitstand-Update): die Sitzung kennt im Verlauf noch die alten Schemas und
  // verlässt sich darauf („das Werkzeug hat keinen Parameter harness“) – dann neu beginnen, mit dem Verlauf als Übergabe
  const prev = repo.getSetting<string | null>(toolsSigKey(projectId, harness), null) === coordinatorToolsSignature() ? sessions[harness] : undefined
  if (prev) {
    // Alles, was diese Sitzung noch nicht gesehen hat: Züge einer anderen Harness oder auf einem anderen Gerät
    const since = history.filter((m) => m.createdAt > prev.updatedAt)
    if (since.length) return { resumeSessionId: prev.sessionId, catchUp: buildCatchUpNote(last && last !== harness ? last : harness, since, 12).replace('in diesem Thread', 'im Projekt-Chat') || null, history: null }
    return { resumeSessionId: prev.sessionId, catchUp: null, history: null }
  }
  const text = buildCoordinatorHistory(history)
  return { resumeSessionId: null, catchUp: null, history: text || null }
}

/** Projektordner fehlt (z. B. SSH-Projekt): leerer eigener Ordner statt Home – dort lägen Schlüssel und ~/.claude-Einstellungen. */
function emptyCoordinatorDir(projectId: string): string {
  const dir = join(getCtx().dataDir, 'coordinator-cwd', projectId.replace(/[^A-Za-z0-9_-]/g, '_'))
  mkdirSync(dir, { recursive: true })
  return dir
}

/** Lauf-Eingabe eines Koordinator-Zugs; Zug und Vorwärmen bauen sie gleich, damit der vorgewärmte Prozess passt. */
function coordinatorRunInput(project: Project, choice: CoordinatorChoice, plan: TurnPlan, mcp: { url: string; token: string }, prompt: string): HarnessRunInput {
  // Skills sind Anleitungen (keine Werkzeuge): der Koordinator bekommt sie wie Threads, im Plus-Menü abwählbar
  const skills = activeSkills({ kind: 'coordinator', projectId: project.id }, choice.harness)
  const ctx = buildCoordinatorSystemContext(choice.harness, plan.history)
  return {
    threadId: `coordinator:${project.id}`,
    projectId: project.id,
    role: 'coordinator',
    // Der Koordinator läuft immer auf diesem Mac (nur lesend); Threads gehen an den Arbeitsort des Projekts
    location: { kind: 'local', cwd: existsSync(project.path) ? project.path : emptyCoordinatorDir(project.id) },
    prompt,
    systemContext: choice.harness === 'claude-code' || !skills.length ? ctx : `${ctx}\n\n${skillsContextNote(skills)}`,
    skills,
    model: choice.model,
    effort: choice.effort,
    resumeSessionId: plan.resumeSessionId,
    mcp,
    // Nur ausdrücklich im Plus-Menü eingeschaltete Web-Connectors, über den Proxy und dort nur lesend
    extraMcp: mcp.url ? coordinatorConnectors(project.id, choice.harness, (id) => ({ url: connectorProxyUrl(mcp.url, id), token: mcp.token })) : []
  }
}

/**
 * Startet den Koordinator-Prozess für den nächsten Zug schon vorab (nur Harnesses mit Vorwärmen, z. B. Claude Code):
 * beim Fokus auf das Eingabefeld und nach jedem Zug. Passt beim Senden etwas nicht mehr (Harness, Modell, Sitzung),
 * startet der Zug wie bisher neu.
 */
export function prewarmChat(projectId: string): void {
  const project = getRepo().getProject(projectId)
  const run = runs.get(projectId)
  // Gesperrt (läuft auf einem anderen Gerät): kein Zug möglich, also auch nicht vorwärmen
  if (!project || project.lockedByDevice || run?.busy || run?.queue.length) return
  const choice = coordinatorChoiceFor(project)
  const adapter = getAdapter(choice.harness)
  if (!adapter.prewarm || !harnessPickability(choice.harness, cachedHarness(choice.harness)).pickable) return
  if (harnessPolicyBlock(getRepo(), projectId, choice.harness)) return
  let mcp: { url: string; token: string }
  try {
    mcp = getMcpEndpoint({ projectId, role: 'coordinator' })
  } catch {
    return
  }
  adapter.prewarm(coordinatorRunInput(project, choice, planTurn(projectId, choice.harness, []), mcp, ''))
}

async function runTurn(projectId: string, texts: string[]): Promise<void> {
  const repo = getRepo()
  const project = repo.getProject(projectId)
  if (!project) return
  const run = getRun(projectId)
  run.stopped = false
  const choice = coordinatorChoiceFor(project)
  const harness = choice.harness

  // Nur was wirklich nicht geht, hält den Zug auf: nicht installiert oder nicht angemeldet
  const pick = harnessPickability(harness, cachedHarness(harness))
  if (!pick.pickable) {
    postMessage({ projectId, role: 'system', kind: 'error', content: `Der Koordinator kann nicht antworten: ${pick.reason}. ${pick.hint ?? ''}`.trim(), meta: { harness } })
    return
  }
  // Organisations-Richtlinie „Erlaubte Harnesses“
  const policyBlock = harnessPolicyBlock(repo, projectId, harness)
  if (policyBlock) {
    postMessage({ projectId, role: 'system', kind: 'error', content: `Der Koordinator kann nicht antworten: ${HARNESS_LABELS[harness]} ist gesperrt. ${policyBlock}. Bitte für dieses Projekt eine erlaubte Harness wählen.`, meta: { harness } })
    return
  }

  let mcp: { url: string; token: string }
  try {
    mcp = getMcpEndpoint({ projectId, role: 'coordinator' })
  } catch {
    postMessage({ projectId, role: 'system', kind: 'error', content: `Die ${PRODUCT_NAME}-Werkzeuge (MCP) sind gerade nicht erreichbar – ohne sie kann der Koordinator keine Threads starten. Bitte gleich noch einmal versuchen.` })
    return
  }

  // Kontext-Hash gilt nur innerhalb derselben Harness-Sitzung
  if (run.contextHarness !== harness) {
    run.contextHash = null
    run.contextHarness = harness
  }

  const attempt = async (plan: TurnPlan): Promise<{ ok: boolean; error?: string; sessionLost?: boolean }> => {
    if (!plan.resumeSessionId) run.contextHash = null
    const { prompt, contextHash } = buildTurnPrompt(projectId, texts, run)
    const fullPrompt = plan.catchUp ? `${plan.catchUp}\n\n${prompt}` : prompt
    const adapter = getAdapter(harness)
    const handle = adapter.start(coordinatorRunInput(project, choice, plan, mcp, fullPrompt))
    run.run = handle

    let streamId: string | null = null
    let streamBuf = ''
    let lastPosted = ''
    let retryNoted = false
    let limitNoted = false
    let result: { text: string; isError: boolean; costUsd?: number; inputTokens?: number; outputTokens?: number } | null = null
    const errors: string[] = []
    let exitCode: number | null = null
    const flush = (finalText?: string, stopped = false) => {
      const content = (finalText ?? streamBuf).trim() ? (finalText ?? streamBuf) : ''
      if (content) {
        postMessage({ projectId, role: 'coordinator', content, meta: { harness, ...(streamId ? { streamId } : {}), ...(stopped ? { stopped: true } : {}) } })
        lastPosted = content
      }
      streamId = null
      streamBuf = ''
    }
    const onEvent = (e: HarnessEvent) => {
      switch (e.type) {
        case 'session':
          if (e.sessionId) saveSession(projectId, harness, e.sessionId)
          break
        case 'text':
          if (e.partial) {
            if (!streamId) streamId = newId('stm')
            streamBuf += e.text
            emitUi({ type: 'message.delta', projectId, threadId: null, messageId: streamId, text: e.text })
          } else flush(e.text)
          break
        case 'tool_use':
          // Werkzeug-Aufrufe zeigen sich über ihre Folgen (Thread-Karte, Routing-Karte, Entscheidung); Text davor abschließen
          if (streamBuf.trim()) flush()
          break
        case 'retry':
          if (!retryNoted) {
            retryNoted = true
            postMessage({
              projectId,
              role: 'system',
              kind: 'status',
              content: `Der Koordinator erreicht die API gerade nicht und versucht es erneut${e.maxRetries ? ` (bis zu ${e.maxRetries}×)` : ''}. Prüfe Netz, VPN oder Proxy – mit Stopp brichst du ab.`,
              meta: { retry: true }
            })
          }
          break
        case 'limit':
          if (!limitNoted) {
            limitNoted = true
            try {
              markHarnessLimited(harness, e.resetsAt)
            } catch {
              /* Routing optional */
            }
            postMessage({
              projectId,
              role: 'system',
              kind: 'error',
              content: `${HARNESS_LABELS[harness]} ist im Limit: ${e.message}. Wähle unten eine andere Harness für den Koordinator – der Verlauf geht mit.`,
              meta: { limit: true, harness, resetsAt: e.resetsAt ?? null }
            })
          }
          break
        case 'error':
          errors.push(e.message)
          break
        case 'result':
          result = { text: e.text, isError: !!e.isError, costUsd: e.costUsd, inputTokens: e.inputTokens, outputTokens: e.outputTokens }
          break
        case 'exit':
          exitCode = e.code
          break
        default:
          break
      }
    }
    try {
      for await (const e of handle.events) {
        try {
          onEvent(e)
        } catch (err) {
          console.error('[koordinator] Event nicht verarbeitet:', e.type, err)
        }
      }
    } finally {
      run.run = null
    }
    if (run.stopped) {
      flush(undefined, true)
      return { ok: true }
    }
    const res = result as { text: string; isError: boolean; costUsd?: number; inputTokens?: number; outputTokens?: number } | null
    if (res && !res.isError && res.text.trim() && res.text.trim() !== lastPosted.trim() && !streamBuf.trim()) flush(res.text)
    else flush()
    const failed = res ? res.isError : exitCode !== 0 || errors.length > 0
    if (failed) {
      if (limitNoted) return { ok: true } // Limit ist schon gemeldet
      const error = [res?.isError ? res.text : '', ...errors].filter((x) => x?.trim()).join('; ') || `${HARNESS_LABELS[harness]} beendet mit Code ${exitCode}`
      return { ok: false, error, sessionLost: !!plan.resumeSessionId && /session|resume|conversation|thread .*not found|no rollout/i.test(error) }
    }
    run.contextHash = contextHash
    repo.addEvent('coordinator.turn', { messages: texts.length, harness, model: choice.model, costUsd: res?.costUsd, inputTokens: res?.inputTokens, outputTokens: res?.outputTokens }, projectId)
    return { ok: true }
  }

  let plan = planTurn(projectId, harness, texts.map((t) => t.trim()))
  let res = await attempt(plan)
  // Sitzung nicht mehr fortsetzbar (z. B. nach Gerätewechsel) → einmal frisch starten, mit dem Verlauf als Übergabe
  if (!res.ok && res.sessionLost && !run.stopped) {
    dropSession(projectId, harness)
    plan = planTurn(projectId, harness, texts.map((t) => t.trim()))
    res = await attempt(plan)
  }
  repo.setSetting(lastHarnessKey(projectId), harness)
  // Stand der Sitzung: alles bis hier hat sie gesehen (sonst käme die eigene Antwort beim nächsten Zug als Nachtrag)
  const seen = loadSessions(projectId)[harness]
  if (seen) saveSession(projectId, harness, seen.sessionId)
  if (run.stopped) {
    postMessage({ projectId, role: 'system', kind: 'status', content: 'Gestoppt.' })
    return
  }
  if (!res.ok) {
    console.error('[koordinator] Zug fehlgeschlagen:', res.error)
    postMessage({ projectId, role: 'system', kind: 'error', content: `Der Koordinator (${HARNESS_LABELS[harness]}) konnte nicht antworten: ${res.error ?? 'unbekannter Fehler'}`, meta: { harness } })
  }
}

// ---------- Interne Events ----------
export interface ThreadFinishedEvent {
  projectId: string
  threadId: string
  status: string
  /** Kurzfassung des Ergebnisses (letzte Antwort der Harness), optional. */
  summary?: string
  /** Wer den Lauf angestoßen hat (threads/manager threadRunOrigin); fehlt = unbekannt. */
  origin?: 'user' | 'coordinator'
}

let initialized = false
/** Abonniert interne Events (siehe docs/ARCHITEKTUR.md, „Interne Events“). */
export function initCoordinator(): void {
  const harnessOf = (projectId: string) => {
    const p = getRepo().getProject(projectId)
    return p ? coordinatorChoiceFor(p).harness : null
  }
  setCoordinatorHarnessResolver(harnessOf)
  setSkillsCoordinatorHarnessResolver(harnessOf)
  if (initialized) return
  initialized = true
  internal.on('thread.finished', (e: ThreadFinishedEvent) => {
    try {
      const t = getRepo().getThread(e.threadId)
      const title = t?.title ?? e.threadId
      const summary = e.summary?.trim() ? `: ${e.summary.trim().slice(0, 4000)}` : ''
      // threadId + finished: nimmt ein Zug des Nutzers diesen Hinweis mit, entfällt die eigene Rückmeldung zu diesem Thread
      pushCoordinatorNote(e.projectId, `Thread „${title}“ (${e.threadId}) ist beendet, Status ${e.status}${summary}`, { threadId: e.threadId, finished: true })
    } catch (err) {
      console.warn('[koordinator] thread.finished nicht verarbeitet:', err)
    }
    try {
      settleRoutedReactions(e.projectId, e.threadId, e.status)
      clearThreadWorking(e.projectId, e.threadId)
    } catch (err) {
      console.warn('[koordinator] Status-Reaktion nicht aktualisiert:', err)
    }
  })
}
