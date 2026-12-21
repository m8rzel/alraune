// Werkzeuge für geplante Aufgaben (schedule_create, schedule_list, schedule_delete) im Leitstand-MCP-Server, für Threads
// und den Koordinator. Damit landen Bitten wie „prüfe alle 10 Minuten, ob … erreichbar ist“ im Planer von Alraune
// (Bibliothek › Geplante Aufgaben) statt in einem sitzungsgebundenen Zeitplan der Harness (Claude Codes CronCreate,
// der mit dem Prozess endet und in Alraune unsichtbar bleibt).
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { SCHEDULE_MIN_INTERVAL_MINUTES, type ScheduledTask, type ScheduleInput, type ScheduleMode } from '@shared/api/hub'
import { PRODUCT_NAME } from '@shared/brand'
import { HARNESS_IDS, type HarnessId } from '@shared/types'
import { getRepo } from '../context'
import { ToolError } from '../mcp/tools'
import { deleteSchedule, getSchedule, listSchedules, saveSchedule } from './scheduler'

export const SCHEDULE_TOOL_NAMES = ['schedule_create', 'schedule_list', 'schedule_delete'] as const

export interface ScheduleToolDef {
  name: (typeof SCHEDULE_TOOL_NAMES)[number]
  description: string
  inputSchema: z.ZodRawShape
  handler: (args: never) => Promise<CallToolResult>
}

const DAY_NAMES = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa']

const text = (t: string): CallToolResult => ({ content: [{ type: 'text', text: t }] })
async function run(fn: () => CallToolResult): Promise<CallToolResult> {
  try {
    return fn()
  } catch (err) {
    return { content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }], isError: true }
  }
}

export function rhythmText(t: Pick<ScheduledTask, 'frequency' | 'time' | 'weekdays' | 'intervalMinutes'>): string {
  if (t.frequency === 'interval') {
    const n = t.intervalMinutes ?? 0
    if (n % 1440 === 0) return n === 1440 ? 'alle 24 Stunden' : `alle ${n / 1440} Tage`
    if (n % 60 === 0) return n === 60 ? 'stündlich' : `alle ${n / 60} Stunden`
    return `alle ${n} Minuten`
  }
  if (t.frequency === 'daily') return `täglich um ${t.time}`
  return `${[1, 2, 3, 4, 5, 6, 0].filter((d) => t.weekdays.includes(d)).map((d) => DAY_NAMES[d]).join(', ')} um ${t.time}`
}

function local(iso: string | null): string {
  if (!iso) return '–'
  return new Date(iso).toLocaleString('de-DE', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
}

function line(t: ScheduledTask): string {
  const target =
    t.mode === 'coordinator' ? 'an den Koordinator' : t.mode === 'followup' ? `als Nachricht an Thread ${t.targetThreadId}` : 'je Lauf ein neuer Thread'
  const state = t.enabled ? `nächster Lauf ${local(t.nextRunAt)}` : 'ausgeschaltet'
  const last = t.lastRunAt ? `, zuletzt ${local(t.lastRunAt)}${t.lastStatus === 'error' ? ` (Fehler: ${t.lastError})` : ''}` : ''
  return `- ${t.id}: „${t.title}“, ${rhythmText(t)}, ${target}; ${state}${last}\n  Auftrag: ${t.prompt}`
}

/** Zeitplan-Felder für das Werkzeug: entweder every_minutes oder time (+ weekdays). */
const timingShape = {
  every_minutes: z
    .number()
    .int()
    .min(SCHEDULE_MIN_INTERVAL_MINUTES)
    .max(10080)
    .optional()
    .describe(`Abstand in Minuten (mindestens ${SCHEDULE_MIN_INTERVAL_MINUTES}), z. B. 10 für „alle 10 Minuten“, 60 für stündlich. Nicht zusammen mit time.`),
  time: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .optional()
    .describe('Lokale Uhrzeit HH:MM für tägliche oder wöchentliche Läufe, z. B. "07:30". Nicht zusammen mit every_minutes.'),
  weekdays: z
    .array(z.number().int().min(0).max(6))
    .optional()
    .describe('Nur mit time: Wochentage 0 = Sonntag … 6 = Samstag. Leer oder weggelassen = täglich.')
}

type Timing = { every_minutes?: number; time?: string; weekdays?: number[] }

function timingInput(a: Timing): Pick<ScheduleInput, 'frequency' | 'time' | 'weekdays' | 'intervalMinutes'> {
  if (a.every_minutes !== undefined && a.time) throw new ToolError('Entweder every_minutes oder time angeben, nicht beides.')
  if (a.every_minutes !== undefined) return { frequency: 'interval', time: '00:00', weekdays: [], intervalMinutes: a.every_minutes }
  if (!a.time) throw new ToolError('Wann soll es laufen? every_minutes (z. B. 10) oder time (HH:MM, optional mit weekdays) angeben.')
  const days = [...new Set(a.weekdays ?? [])]
  if (!days.length || days.length === 7) return { frequency: 'daily', time: a.time, weekdays: [], intervalMinutes: null }
  return { frequency: 'weekly', time: a.time, weekdays: days, intervalMinutes: null }
}

function created(t: ScheduledTask): CallToolResult {
  const how =
    t.mode === 'followup'
      ? 'Bei jedem Lauf bekommt der Thread den Auftrag als Nachricht und arbeitet ihn ab.'
      : t.mode === 'thread'
        ? 'Bei jedem Lauf startet ein neuer Thread.'
        : 'Bei jedem Lauf geht der Auftrag an den Koordinator im Projekt-Chat.'
  return text(
    `Geplante Aufgabe angelegt (${t.id}): „${t.title}“, ${rhythmText(t)}. Nächster Lauf: ${local(t.nextRunAt)}. ${how}\n` +
      `Sie läuft im Planer von ${PRODUCT_NAME}, solange die App offen ist (verpasste Läufe holt sie beim nächsten Start einmal nach), ` +
      `und steht unter Bibliothek › Geplante Aufgaben, wo der Nutzer sie pausieren, ändern oder löschen kann. Sag ihm das kurz.`
  )
}

function ownSchedule(projectId: string, id: string): ScheduledTask {
  let t: ScheduledTask
  try {
    t = getSchedule(id)
  } catch {
    throw new ToolError(`Keine geplante Aufgabe ${id}. Mit schedule_list nachsehen.`)
  }
  if (t.projectId !== projectId) throw new ToolError(`Keine geplante Aufgabe ${id} in diesem Projekt.`)
  return t
}

const LIST_DESCRIPTION = 'Listet die geplanten Aufgaben dieses Projekts (Rhythmus, Ziel, nächster und letzter Lauf, Auftrag).'
const DELETE_DESCRIPTION = 'Löscht eine geplante Aufgabe dieses Projekts (z. B. wenn der Nutzer „stopp“ oder „nicht mehr prüfen“ sagt). id aus schedule_list.'

function listTool(projectId: string): ScheduleToolDef {
  return {
    name: 'schedule_list',
    description: LIST_DESCRIPTION,
    inputSchema: {},
    handler: async () =>
      run(() => {
        const list = listSchedules(projectId)
        return text(list.length ? list.map(line).join('\n') : 'Keine geplanten Aufgaben in diesem Projekt.')
      })
  }
}

function deleteTool(projectId: string): ScheduleToolDef {
  return {
    name: 'schedule_delete',
    description: DELETE_DESCRIPTION,
    inputSchema: { id: z.string().min(1) },
    handler: (async (a: { id: string }) =>
      run(() => {
        const t = ownSchedule(projectId, a.id)
        deleteSchedule(t.id)
        return text(`Geplante Aufgabe „${t.title}“ gelöscht.`)
      })) as ScheduleToolDef['handler']
  }
}

/** Werkzeuge im Thread-Bezug: standardmäßig bekommt dieser Thread den Auftrag bei jedem Lauf als Nachricht. */
export function threadScheduleToolDefs(projectId: string, threadId: string | null): ScheduleToolDef[] {
  return [
    {
      name: 'schedule_create',
      description:
        `Legt eine wiederkehrende Aufgabe im Planer von ${PRODUCT_NAME} an. Nutze das immer, wenn der Nutzer etwas regelmäßig ` +
        `oder später wieder erledigt haben will („alle 10 Minuten prüfen, ob … erreichbar ist“, „jeden Morgen um 8 …“, „freitags …“) – ` +
        `nie einen eigenen Zeitplan der Harness (CronCreate, /loop, sleep-Schleifen). Die Aufgabe läuft weiter, auch wenn dieser Lauf endet, ` +
        `und der Nutzer sieht und verwaltet sie unter Bibliothek › Geplante Aufgaben. ` +
        `target "this_thread" (Standard): dieser Thread bekommt den Auftrag bei jedem Lauf als Nachricht – passend für Überwachen und ` +
        `Nachfassen, du hast dann den Verlauf (z. B. ob die Seite beim letzten Mal schon down war). "new_thread": je Lauf ein frischer Thread ` +
        `(z. B. täglicher Bericht). "coordinator": Auftrag an den Koordinator im Projekt-Chat. ` +
        `prompt so schreiben, dass er allein verständlich ist (was prüfen, wann melden, wann still bleiben). Den ersten Lauf, falls gewünscht, gleich selbst erledigen.`,
      inputSchema: {
        title: z.string().min(1).max(80).describe('Kurzer Titel für die Liste, z. B. „heydyno.de erreichbar?“'),
        prompt: z.string().min(1).describe('Auftrag für jeden Lauf, vollständig und ohne Bezug auf „oben“.'),
        ...timingShape,
        target: z.enum(['this_thread', 'new_thread', 'coordinator']).optional().describe('Wohin jeder Lauf geht; Standard this_thread.'),
        harness: z.enum(HARNESS_IDS as unknown as [HarnessId, ...HarnessId[]]).optional().describe('Nur bei new_thread: Harness des neuen Threads (sonst Routing).')
      },
      handler: (async (a: Timing & { title: string; prompt: string; target?: 'this_thread' | 'new_thread' | 'coordinator'; harness?: HarnessId }) =>
        run(() => {
          const target = a.target ?? 'this_thread'
          if (target === 'this_thread' && !threadId) throw new ToolError('Kein Thread-Bezug: target "new_thread" oder "coordinator" wählen.')
          const mode: ScheduleMode = target === 'this_thread' ? 'followup' : target === 'new_thread' ? 'thread' : 'coordinator'
          const t = saveSchedule(
            {
              projectId,
              title: a.title,
              prompt: a.prompt,
              ...timingInput(a),
              mode,
              targetThreadId: mode === 'followup' ? threadId : null,
              harness: mode === 'thread' ? (a.harness ?? null) : null,
              enabled: true
            },
            new Date(),
            threadId ? `thread:${threadId}` : 'mcp'
          )
          getRepo().addEvent('schedule.created', { scheduleId: t.id, by: threadId ? 'thread' : 'mcp' }, projectId, threadId ?? undefined)
          return created(t)
        })) as ScheduleToolDef['handler']
    },
    listTool(projectId),
    deleteTool(projectId)
  ]
}

/** Werkzeuge im Koordinator-Bezug: Ziel ist der Projekt-Chat, ein neuer Thread je Lauf oder ein bestehender Thread. */
export function coordinatorScheduleToolDefs(projectId: string): ScheduleToolDef[] {
  return [
    {
      name: 'schedule_create',
      description:
        `Legt eine wiederkehrende Aufgabe im Planer von ${PRODUCT_NAME} an (sichtbar unter Bibliothek › Geplante Aufgaben). Nutze das, ` +
        `wenn der Nutzer etwas regelmäßig erledigt haben will („alle 10 Minuten prüfen …“, „jeden Morgen um 8 …“). ` +
        `target "coordinator" (Standard): Auftrag kommt bei jedem Lauf zu dir in den Projekt-Chat. "new_thread": je Lauf ein frischer Thread. ` +
        `"thread": ein bestehender Thread (thread_id) bekommt den Auftrag als Nachricht – gut zum Überwachen mit Verlauf.`,
      inputSchema: {
        title: z.string().min(1).max(80),
        prompt: z.string().min(1).describe('Auftrag für jeden Lauf, vollständig und allein verständlich.'),
        ...timingShape,
        target: z.enum(['coordinator', 'new_thread', 'thread']).optional(),
        thread_id: z.string().optional().describe('Nur bei target "thread".'),
        harness: z.enum(HARNESS_IDS as unknown as [HarnessId, ...HarnessId[]]).optional().describe('Nur bei new_thread.')
      },
      handler: (async (a: Timing & { title: string; prompt: string; target?: 'coordinator' | 'new_thread' | 'thread'; thread_id?: string; harness?: HarnessId }) =>
        run(() => {
          const target = a.target ?? 'coordinator'
          if (target === 'thread' && !a.thread_id) throw new ToolError('target "thread" braucht thread_id.')
          const mode: ScheduleMode = target === 'thread' ? 'followup' : target === 'new_thread' ? 'thread' : 'coordinator'
          const t = saveSchedule(
            {
              projectId,
              title: a.title,
              prompt: a.prompt,
              ...timingInput(a),
              mode,
              targetThreadId: mode === 'followup' ? a.thread_id! : null,
              harness: mode === 'thread' ? (a.harness ?? null) : null,
              enabled: true
            },
            new Date(),
            'coordinator'
          )
          getRepo().addEvent('schedule.created', { scheduleId: t.id, by: 'coordinator' }, projectId)
          return created(t)
        })) as ScheduleToolDef['handler']
    },
    listTool(projectId),
    deleteTool(projectId)
  ]
}
