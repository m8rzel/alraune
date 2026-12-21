// Werkzeuge für geplante Aufgaben (schedule_create, schedule_list, schedule_delete) im Leitstand-MCP-Server, für Threads
// und den Koordinator. Damit landen Bitten wie „prüfe alle 10 Minuten, ob … erreichbar ist“ im Planer von Alraune
// (Bibliothek › Geplante Aufgaben) statt in einem sitzungsgebundenen Zeitplan der Harness (Claude Codes CronCreate,
// der mit dem Prozess endet und in Alraune unsichtbar bleibt).
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { SCHEDULE_MIN_INTERVAL_MINUTES, type ScheduledTask, type ScheduleInput, type ScheduleMode } from '@shared/api/hub'
import { PRODUCT_NAME } from '@shared/brand'
import { HARNESS_IDS, type HarnessId } from '@shared/types'
import { localeTag } from '@shared/i18n'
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

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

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
    if (n % 1440 === 0) return n === 1440 ? 'every 24 hours' : `every ${n / 1440} days`
    if (n % 60 === 0) return n === 60 ? 'hourly' : `every ${n / 60} hours`
    return `every ${n} minutes`
  }
  if (t.frequency === 'daily') return `daily at ${t.time}`
  return `${[1, 2, 3, 4, 5, 6, 0].filter((d) => t.weekdays.includes(d)).map((d) => DAY_NAMES[d]).join(', ')} at ${t.time}`
}

function local(iso: string | null): string {
  if (!iso) return '–'
  return new Date(iso).toLocaleString(localeTag(), { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
}

function line(t: ScheduledTask): string {
  const target =
    t.mode === 'coordinator' ? 'to the coordinator' : t.mode === 'followup' ? `as a message to thread ${t.targetThreadId}` : 'a new thread per run'
  const state = t.enabled ? `next run ${local(t.nextRunAt)}` : 'turned off'
  const last = t.lastRunAt ? `, last ${local(t.lastRunAt)}${t.lastStatus === 'error' ? ` (error: ${t.lastError})` : ''}` : ''
  return `- ${t.id}: "${t.title}", ${rhythmText(t)}, ${target}; ${state}${last}\n  Task: ${t.prompt}`
}

/** Zeitplan-Felder für das Werkzeug: entweder every_minutes oder time (+ weekdays). */
const timingShape = {
  every_minutes: z
    .number()
    .int()
    .min(SCHEDULE_MIN_INTERVAL_MINUTES)
    .max(10080)
    .optional()
    .describe(`Interval in minutes (at least ${SCHEDULE_MIN_INTERVAL_MINUTES}), e.g. 10 for "every 10 minutes", 60 for hourly. Not together with time.`),
  time: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .optional()
    .describe('Local time HH:MM for daily or weekly runs, e.g. "07:30". Not together with every_minutes.'),
  weekdays: z
    .array(z.number().int().min(0).max(6))
    .optional()
    .describe('Only with time: weekdays 0 = Sunday … 6 = Saturday. Empty or omitted = daily.')
}

type Timing = { every_minutes?: number; time?: string; weekdays?: number[] }

function timingInput(a: Timing): Pick<ScheduleInput, 'frequency' | 'time' | 'weekdays' | 'intervalMinutes'> {
  if (a.every_minutes !== undefined && a.time) throw new ToolError('Pass either every_minutes or time, not both.')
  if (a.every_minutes !== undefined) return { frequency: 'interval', time: '00:00', weekdays: [], intervalMinutes: a.every_minutes }
  if (!a.time) throw new ToolError('When should it run? Pass every_minutes (e.g. 10) or time (HH:MM, optionally with weekdays).')
  const days = [...new Set(a.weekdays ?? [])]
  if (!days.length || days.length === 7) return { frequency: 'daily', time: a.time, weekdays: [], intervalMinutes: null }
  return { frequency: 'weekly', time: a.time, weekdays: days, intervalMinutes: null }
}

function created(t: ScheduledTask): CallToolResult {
  const how =
    t.mode === 'followup'
      ? 'On every run the thread gets the task as a message and works on it.'
      : t.mode === 'thread'
        ? 'Every run starts a new thread.'
        : 'On every run the task goes to the coordinator in the project chat.'
  return text(
    `Scheduled task created (${t.id}): "${t.title}", ${rhythmText(t)}. Next run: ${local(t.nextRunAt)}. ${how}\n` +
      `It runs in the ${PRODUCT_NAME} scheduler while the app is open (missed runs are caught up once at the next start), ` +
      `and is listed under Library › Scheduled tasks, where the user can pause, change or delete it. Tell them that briefly.`
  )
}

function ownSchedule(projectId: string, id: string): ScheduledTask {
  let t: ScheduledTask
  try {
    t = getSchedule(id)
  } catch {
    throw new ToolError(`No scheduled task ${id}. Check with schedule_list.`)
  }
  if (t.projectId !== projectId) throw new ToolError(`No scheduled task ${id} in this project.`)
  return t
}

const LIST_DESCRIPTION = "Lists this project's scheduled tasks (rhythm, target, next and last run, task)."
const DELETE_DESCRIPTION = 'Deletes a scheduled task of this project (e.g. when the user says "stop" or "stop checking"). id from schedule_list.'

function listTool(projectId: string): ScheduleToolDef {
  return {
    name: 'schedule_list',
    description: LIST_DESCRIPTION,
    inputSchema: {},
    handler: async () =>
      run(() => {
        const list = listSchedules(projectId)
        return text(list.length ? list.map(line).join('\n') : 'No scheduled tasks in this project.')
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
        return text(`Scheduled task "${t.title}" deleted.`)
      })) as ScheduleToolDef['handler']
  }
}

/** Werkzeuge im Thread-Bezug: standardmäßig bekommt dieser Thread den Auftrag bei jedem Lauf als Nachricht. */
export function threadScheduleToolDefs(projectId: string, threadId: string | null): ScheduleToolDef[] {
  return [
    {
      name: 'schedule_create',
      description:
        `Creates a recurring task in the ${PRODUCT_NAME} scheduler. Always use this when the user wants something done regularly ` +
        `or again later ("check every 10 minutes whether … is reachable", "every morning at 8 …", "on Fridays …"), ` +
        `never a schedule of the harness itself (CronCreate, /loop, sleep loops). The task keeps running even when this run ends, ` +
        `and the user sees and manages it under Library › Scheduled tasks. ` +
        `target "this_thread" (default): this thread gets the task as a message on every run, suited for monitoring and ` +
        `follow-ups since you then have the history (e.g. whether the site was already down last time). "new_thread": a fresh thread per run ` +
        `(e.g. a daily report). "coordinator": the task goes to the coordinator in the project chat. ` +
        `Write the prompt so it stands on its own (what to check, when to report, when to stay quiet). If wanted, do the first run yourself right away.`,
      inputSchema: {
        title: z.string().min(1).max(80).describe('Short title for the list, e.g. "heydyno.de reachable?"'),
        prompt: z.string().min(1).describe('Task for every run, complete and without referring to "above".'),
        ...timingShape,
        target: z.enum(['this_thread', 'new_thread', 'coordinator']).optional().describe('Where every run goes; default this_thread.'),
        harness: z.enum(HARNESS_IDS as unknown as [HarnessId, ...HarnessId[]]).optional().describe('Only with new_thread: harness of the new thread (otherwise routing).')
      },
      handler: (async (a: Timing & { title: string; prompt: string; target?: 'this_thread' | 'new_thread' | 'coordinator'; harness?: HarnessId }) =>
        run(() => {
          const target = a.target ?? 'this_thread'
          if (target === 'this_thread' && !threadId) throw new ToolError('No thread scope: choose target "new_thread" or "coordinator".')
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
        `Creates a recurring task in the ${PRODUCT_NAME} scheduler (visible under Library › Scheduled tasks). Use this ` +
        `when the user wants something done regularly ("check every 10 minutes …", "every morning at 8 …"). ` +
        `target "coordinator" (default): the task comes to you in the project chat on every run. "new_thread": a fresh thread per run. ` +
        `"thread": an existing thread (thread_id) gets the task as a message, good for monitoring with history.`,
      inputSchema: {
        title: z.string().min(1).max(80),
        prompt: z.string().min(1).describe('Task for every run, complete and understandable on its own.'),
        ...timingShape,
        target: z.enum(['coordinator', 'new_thread', 'thread']).optional(),
        thread_id: z.string().optional().describe('Only with target "thread".'),
        harness: z.enum(HARNESS_IDS as unknown as [HarnessId, ...HarnessId[]]).optional().describe('Only with new_thread.')
      },
      handler: (async (a: Timing & { title: string; prompt: string; target?: 'coordinator' | 'new_thread' | 'thread'; thread_id?: string; harness?: HarnessId }) =>
        run(() => {
          const target = a.target ?? 'coordinator'
          if (target === 'thread' && !a.thread_id) throw new ToolError('target "thread" needs thread_id.')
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
