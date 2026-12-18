// Werkzeuge des Koordinators – unabhängig von der Harness. Der lokale Leitstand-MCP-Server bietet sie im
// Koordinator-Bezug (?role=coordinator) an; so nutzt jede Harness (Claude Code, Codex, Gemini, OpenCode, Grok) dieselben.
import { createHash } from 'node:crypto'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import type { HarnessId } from '@shared/types'
import { HARNESS_IDS, HARNESS_LABELS, TASK_KIND_LABELS, THREAD_STATUS_LABELS } from '@shared/types'
import { HARNESS_EFFORTS } from '@shared/api/phase2'
import { getRepo } from '../context'
import { resolveDevice } from '../handoff/devices'
import { startHandoff } from '../handoff/service'
import { linkHint, listArtifactsText, publishArtifact, readArtifactForTool, readMemory, requestDecisionAndWait, setThreadChecklist, ToolError, updateArtifactForTool, exportArtifactForTool, writeMemory } from '../mcp/tools'
import { DOWNLOAD_FORMATS, type DownloadFormat } from '@shared/download'
import { recordRoutingDecision, recordRoutingFeedback, resolveRouting, saveRule, suggestRule } from '../routing/service'
import { ruleLabel } from '../routing/router'
import { sendToThread, startThread } from '../threads/manager'
import { postMessage } from './chat'
import { addAgentReaction } from '../messages/reactions'
import { designToolDefs } from '../mcp/design-tools'

export const COORDINATOR_MCP_NAME = 'leitstand'

/** Ein Werkzeug in neutraler Form: Name, Beschreibung, zod-Felder, Handler. */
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
    if (!(err instanceof ToolError)) console.error('[koordinator] Werkzeugfehler:', err)
    return { content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }], isError: true }
  }
}

function threadOfProject(projectId: string, threadId: string) {
  const t = getRepo().getThread(threadId)
  if (!t || t.projectId !== projectId) throw new ToolError(`Thread ${threadId} gehört nicht zu diesem Projekt. thread_list zeigt alle.`)
  return t
}

/** Fingerabdruck der Werkzeug-Schemas: ändert er sich (Leitstand-Update), kennt eine fortgesetzte Sitzung noch die alten. */
let toolsSig: string | null = null
export function coordinatorToolsSignature(): string {
  if (toolsSig) return toolsSig
  try {
    const defs = coordinatorToolDefs('prj_signatur').map((d) => [d.name, d.description, z.toJSONSchema(z.object(d.inputSchema), { unrepresentable: 'any' })])
    toolsSig = createHash('sha1').update(JSON.stringify(defs)).digest('hex').slice(0, 16)
  } catch {
    toolsSig = 'unbekannt'
  }
  return toolsSig
}

/** Die Werkzeuge des Koordinators als Liste (für den MCP-Server und für Tests). signal: Abbruch von außen, falls der Aufruf keinen eigenen mitbringt. */
export function coordinatorToolDefs(projectId: string, signal: () => AbortSignal | undefined = () => undefined): CoordinatorToolDef[] {
  return [
    tool(
      'thread_start',
      'Startet einen Thread (eine Aufgabe für eine Harness). Der Router wählt die Harness nach den Routing-Regeln, außer du gibst harness ausdrücklich vor (nur wenn der Nutzer es in dieser Nachricht verlangt). Der prompt muss für sich allein verständlich sein.',
      {
        title: z.string().min(1).describe('Kurzer Titel, z. B. "Login-Bug beheben"'),
        prompt: z.string().min(1).describe('Vollständiger Auftrag an den Thread'),
        task_kind: z.string().optional().describe(`Aufgabenart: ${Object.keys(TASK_KIND_LABELS).join(', ')}`),
        harness: z.enum(HARNESS_IDS).optional(),
        model: z.string().optional(),
        effort: z.string().optional().describe('Nur, wenn der Nutzer einen Aufwand nennt (low, medium, high …)')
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
            startedBy: 'coordinator'
          })
          // Falls der Thread-Manager die Entscheidung nicht selbst gespeichert hat
          if (!getRepo().latestRoutingDecision(thread.id)) recordRoutingDecision(thread.id, projectId, res)
          postMessage({
            projectId,
            role: 'coordinator',
            kind: 'thread_card',
            content: thread.title,
            meta: { threadId: thread.id, harness: thread.harness, reason: res.reason }
          })
          const where = thread.branch
            ? ` Arbeitet in eigenem Git-Worktree auf Branch ${thread.branch} – getrennt von anderen Threads, bis zusammengeführt wird.`
            : thread.worktreePath
              ? ` Arbeitet direkt im Projektordner ${thread.worktreePath} (kein Git-Worktree) – gleichzeitige Threads können sich dort in die Quere kommen.`
              : ''
          return text(`Thread gestartet: ${thread.id} „${thread.title}“ mit ${HARNESS_LABELS[thread.harness]}${thread.model ? ` (${thread.model})` : ''}. ${res.reason}.${where}`)
        })
    ),
    tool(
      'thread_message',
      'Schickt eine Nachricht an einen laufenden oder fertigen Thread (Folgeauftrag, Antwort, Korrektur). Mit harness wechselt der Thread ab dieser Nachricht die Harness (Verlauf und Arbeitsstand ziehen mit) – nur, wenn der Nutzer das verlangt.',
      { thread_id: z.string(), text: z.string().min(1), harness: z.enum(HARNESS_IDS).optional() },
      async (a) =>
        run(async () => {
          const t = threadOfProject(projectId, a.thread_id)
          const sw = a.harness && a.harness !== t.harness ? a.harness : undefined
          await sendToThread(a.thread_id, a.text, { from: 'coordinator', ...(sw ? { harness: sw, switchMode: 'once' as const } : {}) })
          return text(sw ? `Nachricht zugestellt, Thread läuft ab jetzt mit ${HARNESS_LABELS[sw]}.` : 'Nachricht zugestellt.')
        })
    ),
    tool(
      'thread_list',
      'Listet alle Threads dieses Projekts mit Status, Harness, Modell, aktuellem Schritt und Arbeitsort (Branch, Worktree-Pfad). Die Dateien eines Threads liegen in seinem Worktree – oft noch nicht committet; mit Read/Glob/Grep auf den Pfad lesen.',
      {},
      async () =>
        run(() => {
          const list = getRepo().listThreads(projectId)
          if (!list.length) return text('Noch keine Threads.')
          return text(
            list
              .map((t) => {
                const where = [t.branch ? `Branch ${t.branch}` : '', t.worktreePath ? `Ordner ${t.worktreePath}` : ''].filter(Boolean).join(', ')
                return `- ${t.id} „${t.title}“ · ${THREAD_STATUS_LABELS[t.status]} · ${HARNESS_LABELS[t.harness]}${t.model ? ` (${t.model})` : ''}${t.stepText ? ` · Schritt: ${t.stepText}` : ''}${where ? ` · ${where}` : ''}`
              })
              .join('\n')
          )
        })
    ),
    tool(
      'decision_request',
      'Fragt den Nutzer mit einer Entscheidungs-Karte im Projekt-Chat und wartet auf die Antwort. Nur für echte Weichenstellungen; einfache Rückfragen stellst du direkt im Text.',
      { question: z.string().min(1), options: z.array(z.string().min(1)).min(1), recommendation: z.string().optional() },
      async (a, extra) =>
        run(async () => {
          const r = await requestDecisionAndWait({ projectId, question: a.question, options: a.options, recommendation: a.recommendation }, extra.signal ?? signal())
          return text(`Antwort des Nutzers: ${r.label}`)
        })
    ),
    tool(
      'memory_read',
      'Liest Projekt-Memory. Ohne slug: Kontext und Liste aller Dokumente; mit slug: genau dieses Dokument.',
      { slug: z.string().optional() },
      async (a) => run(() => text(readMemory(projectId, a.slug || undefined)))
    ),
    tool(
      'memory_write',
      'Schreibt ein Memory-Dokument (ganzer neuer Inhalt, Markdown, versioniert). Für Zielbild slug "zielbild", für allgemeines Wissen "memory".',
      { slug: z.string().min(1), content: z.string(), title: z.string().optional() },
      async (a) =>
        run(() => {
          const d = writeMemory(projectId, a.slug, a.content, 'coordinator', a.title)
          return text(`Gespeichert: ${d.slug}, Version ${d.version}.`)
        })
    ),
    tool(
      'message_react',
      'Reagiert mit einem Emoji auf eine Nachricht im Verlauf (ohne message_id: die letzte Nachricht des Nutzers), z. B. 👀 für „gesehen, arbeite daran“ oder ✅ für „erledigt“. Sparsam einsetzen; ersetzt keine Antwort.',
      { emoji: z.string().min(1).max(16), message_id: z.string().optional() },
      async (a) =>
        run(() => {
          addAgentReaction({ projectId, threadId: null }, a.emoji, 'Koordinator', a.message_id || undefined)
          return text(`Reaktion ${a.emoji} gesetzt.`)
        })
    ),
    tool('artifact_list', 'Listet die Artefakte des Projekts (id, Titel, Art, Version) – egal, welche Harness sie erstellt hat.', {}, async () =>
      run(() => text(listArtifactsText(projectId)))
    ),
    tool(
      'artifact_read',
      'Liest den Inhalt eines Artefakts (HTML oder Markdown-Quelle), standardmäßig die aktuelle Version.',
      { artifact_id: z.string().min(1), version: z.number().int().positive().optional() },
      async (a) => run(() => text(readArtifactForTool(projectId, a.artifact_id, a.version)))
    ),
    tool(
      'artifact_publish',
      'Veröffentlicht ein NEUES Artefakt (eigenständige HTML-Seite oder Markdown) im Projekt. Für Änderungen artifact_update.',
      { title: z.string().min(1), html: z.string().optional(), markdown: z.string().optional() },
      async (a) =>
        run(() => {
          const art = publishArtifact({ projectId, threadId: null }, a)
          return text(`Artefakt veröffentlicht: ${art.title} (${art.id}). ${linkHint(art)}`)
        })
    ),
    tool(
      'artifact_update',
      'Speichert eine neue Version eines bestehenden Artefakts (vollständiger neuer Inhalt). Ältere Versionen bleiben erhalten.',
      { artifact_id: z.string().min(1), html: z.string().optional(), markdown: z.string().optional(), note: z.string().optional() },
      async (a) =>
        run(() => {
          const art = updateArtifactForTool({ projectId, threadId: null }, a.artifact_id, a)
          return text(`Gespeichert: ${art.title} (${art.id}) ist jetzt Version ${art.version}. ${linkHint(art)}`)
        })
    ),
    tool(
      'artifact_export',
      'Legt ein Artefakt als Datei im Ordner „Exporte“ des Projektordners ab: html (eine eigenständige Datei), zip (alles mit index.html und README), pdf, png (1×), png2x (doppelte Auflösung), md (Markdown-Quelle) oder original. Ohne format das Vollständigste. Antwortet mit dem Pfad.',
      { artifact_id: z.string().min(1), format: z.enum(DOWNLOAD_FORMATS as [DownloadFormat, ...DownloadFormat[]]).optional(), version: z.number().int().positive().optional() },
      async (a) => run(async () => text(await exportArtifactForTool(projectId, a.artifact_id, a.format, a.version)))
    ),
    ...designToolDefs({ projectId, threadId: null }),
    tool(
      'checklist_set',
      'Setzt die Checkliste eines Threads (ersetzt sie ganz).',
      { thread_id: z.string(), items: z.array(z.object({ text: z.string().min(1), state: z.enum(['todo', 'doing', 'done']) })) },
      async (a) =>
        run(() => {
          threadOfProject(projectId, a.thread_id)
          const l = setThreadChecklist(a.thread_id, a.items)
          return text(`Checkliste gespeichert (${l.length} Punkte).`)
        })
    ),
    tool(
      'routing_resolve',
      'Zeigt, welche Harness der Router für einen Auftrag wählen würde (Harness, Modell, Ausweich-Reihenfolge, Begründung). Speichert nichts.',
      { prompt: z.string().min(1), task_kind: z.string().optional() },
      async (a) =>
        run(async () => {
          const r = await resolveRouting({ projectId, prompt: a.prompt, taskKind: a.task_kind })
          return text(JSON.stringify(r, null, 2))
        })
    ),
    tool(
      'routing_rule_save',
      'Speichert eine Routing-Regel „Von dir“, wenn der Nutzer sagt, welche Harness wofür genommen werden soll (z. B. „Nimm für Recherche immer Gemini“). Gilt ab dem nächsten Thread.',
      {
        task_kind: z.string().min(1).describe(`Aufgabenart: ${Object.keys(TASK_KIND_LABELS).join(', ')}`),
        harness: z.enum(HARNESS_IDS),
        model: z.string().optional().describe('Nur, wenn der Nutzer ein Modell nennt (z. B. "haiku", "gpt-5.5")'),
        effort: z.string().optional().describe('Nur, wenn der Nutzer einen Aufwand nennt (low, medium, high …)'),
        fallback: z.array(z.enum(HARNESS_IDS)).optional().describe('Ausweich-Reihenfolge'),
        scope: z.enum(['project', 'global']).default('project'),
        keywords: z.array(z.string()).optional().describe('Nur, wenn der Nutzer die Regel auf bestimmte Stichwörter einschränkt'),
        label: z.string().optional().describe('Nur bei eingeschränkten Regeln ein kurzer Name, z. B. "Daten auf dem MacBook"; sonst weglassen')
      },
      async (a) =>
        run(() => {
          const effort = a.effort?.trim() || null
          if (effort && !HARNESS_EFFORTS[a.harness as HarnessId].includes(effort))
            throw new ToolError(`Aufwand „${effort}“ gibt es bei ${HARNESS_LABELS[a.harness as HarnessId]} nicht (möglich: ${HARNESS_EFFORTS[a.harness as HarnessId].join(', ') || 'keiner'})`)
          const rule = saveRule(
            {
              projectId: a.scope === 'global' ? null : projectId,
              taskKind: a.task_kind,
              harness: a.harness as HarnessId,
              model: a.model?.trim() || null,
              effort,
              fallback: (a.fallback ?? []) as HarnessId[],
              match: a.keywords?.length ? { keywords: a.keywords } : {},
              label: a.label ?? TASK_KIND_LABELS[a.task_kind] ?? a.task_kind,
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
            content: `Routing gemerkt: ${TASK_KIND_LABELS[rule.taskKind] ?? rule.taskKind}${rule.match.keywords?.length ? ` (${rule.match.keywords.join(', ')})` : ''} → ${HARNESS_LABELS[rule.harness]}${rule.model ? ` · ${rule.model}` : ''}`,
            meta: { ruleId: rule.id, variant: 'saved' }
          })
          return text(`Regel gespeichert (${rule.id}): ${ruleLabel(rule)} → ${HARNESS_LABELS[rule.harness]}${rule.model ? ` (Modell ${rule.model})` : ''}, ${rule.projectId ? 'dieses Projekt' : 'alle Projekte'}.`)
        })
    ),
    tool(
      'routing_suggest',
      'Schlägt eine Routing-Regel vor, wenn dir ein Muster auffällt (z. B. Recherchen mit Gemini werden seltener nachgebessert). Der Nutzer muss zustimmen; ein Vorschlag wird nie still zur Regel.',
      {
        rule: z.object({
          task_kind: z.string().min(1),
          harness: z.enum(HARNESS_IDS),
          fallback: z.array(z.enum(HARNESS_IDS)).optional(),
          scope: z.enum(['project', 'global']).default('project'),
          keywords: z.array(z.string()).optional(),
          label: z.string().optional(),
          model: z.string().optional().describe('Nur, wenn der Nutzer ein Modell nennt oder das Muster an einem Modell hängt'),
          effort: z.string().optional().describe('Nur, wenn der Nutzer einen Aufwand nennt (low, medium, high …)')
        }),
        evidence: z.string().min(1).describe('Belege in einem Satz, z. B. "Die letzten 4 Recherchen mit Gemini wurden ohne Nachbesserung übernommen."')
      },
      async (a) =>
        run(() => {
          const pid = a.rule.scope === 'global' ? null : projectId
          const effort = a.rule.effort?.trim() || null
          if (effort && !HARNESS_EFFORTS[a.rule.harness as HarnessId].includes(effort))
            throw new ToolError(`Aufwand „${effort}“ gibt es bei ${HARNESS_LABELS[a.rule.harness as HarnessId]} nicht (möglich: ${HARNESS_EFFORTS[a.rule.harness as HarnessId].join(', ') || 'keiner'})`)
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
              label: a.rule.label ?? TASK_KIND_LABELS[a.rule.task_kind] ?? a.rule.task_kind
            },
            a.evidence,
            projectId
          )
          return text(`Vorschlag angelegt (${s.id}); er wartet auf das Ja des Nutzers.`)
        })
    ),
    tool(
      'routing_feedback',
      'Meldet ein Signal zu einem Thread: success (Ergebnis ohne Nachbesserung übernommen), rework (musste nachgebessert werden), limit (Harness im Limit), switch (auf andere Harness gewechselt, harness angeben).',
      { thread_id: z.string(), signal: z.enum(['success', 'rework', 'limit', 'switch']), harness: z.enum(HARNESS_IDS).optional(), note: z.string().optional() },
      async (a) =>
        run(() => {
          threadOfProject(projectId, a.thread_id)
          return text(recordRoutingFeedback(a.thread_id, a.signal, { harness: a.harness as HarnessId | undefined, note: a.note }))
        })
    ),
    tool(
      'handoff_start',
      'Zieht dieses Projekt auf ein anderes Gerät um (Gerätewechsel). device = Name, Teil des Namens (z. B. „Mac mini“) oder ID des Geräts; ist die Angabe unklar, nennt die Antwort die bekannten Geräte. Nur auf ausdrücklichen Wunsch des Nutzers.',
      { device: z.string().min(1) },
      async (a) =>
        run(async () => {
          const m = resolveDevice(getRepo().listDevices(), a.device)
          if ('error' in m) throw new ToolError(m.error)
          await startHandoff(projectId, m.device.id)
          return text(`Gerätewechsel zu ${m.device.name} abgeschlossen – das Projekt läuft jetzt dort und ist hier gesperrt.`)
        })
    )
  ]
}

/** Namen aller Koordinator-Werkzeuge (ohne Präfix; je Harness z. B. mcp__leitstand__thread_start oder leitstand__thread_start). */
export { COORDINATOR_MCP_TOOL_NAMES as COORDINATOR_TOOL_NAMES } from '../mcp/endpoint'
