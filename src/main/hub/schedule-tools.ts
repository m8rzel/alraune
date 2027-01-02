// Tools for scheduled tasks (schedule_create, schedule_list, schedule_delete) in the Leitstand MCP server, for threads
// and the coordinator. This way requests like "check every 10 minutes whether … is reachable" end up in Alraune's scheduler
// (Library › Scheduled tasks) instead of in a session-bound schedule of the harness (Claude Code's CronCreate,
// which ends with the process and stays invisible in Alraune).
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { SCHEDULE_HERE, SCHEDULE_MIN_INTERVAL_MINUTES, type HostedTask, type ScheduleDevice, type ScheduledTask, type ScheduleInput, type ScheduleMode } from '@shared/api/hub'
import { PRODUCT_NAME } from '@shared/brand'
import { HARNESS_IDS, INBOX_PROJECT_ID, type HarnessId } from '@shared/types'
import { localeTag } from '@shared/i18n'
import { getRepo } from '../context'
import { ToolError } from '../mcp/tools'
import { newId } from '../db/db'
import { resolveDevice } from '../handoff/devices'
import { deleteScheduleOn, saveScheduleOn, scheduleDevices } from './schedule-devices'

export const SCHEDULE_TOOL_NAMES = ['schedule_create', 'schedule_list', 'schedule_delete'] as const

export interface ScheduleToolDef {
  name: (typeof SCHEDULE_TOOL_NAMES)[number]
  description: string
  inputSchema: z.ZodRawShape
  handler: (args: never) => Promise<CallToolResult>
}

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

const text = (t: string): CallToolResult => ({ content: [{ type: 'text', text: t }] })
async function run(fn: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await fn()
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

function local(iso: string | null, timeZone?: string): string {
  if (!iso) return '–'
  return new Date(iso).toLocaleString(localeTag(), { ...(timeZone ? { timeZone } : {}), weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
}

function line(t: HostedTask, d: ScheduleDevice): string {
  const target =
    t.mode === 'coordinator' ? 'to the coordinator' : t.mode === 'followup' ? `as a message to thread ${t.targetThreadId}` : 'a new thread per run'
  const state = !t.enabled ? 'turned off' : t.waitsFor ? `paused, because the project runs on ${t.waitsFor} now` : `next run ${local(t.nextRunAt, d.timeZone)}`
  const where = d.id === SCHEDULE_HERE ? 'this computer' : d.state === 'ready' ? d.name : `${d.name} (not reachable, last known state)`
  const last = t.lastRunAt ? `, last ${local(t.lastRunAt, d.timeZone)}${t.lastStatus === 'error' ? ` (error: ${t.lastError})` : ''}` : ''
  return `- ${t.id}: "${t.title}", ${rhythmText(t)}, ${target}, runs on ${where}; ${state}${last}\n  Task: ${t.prompt}`
}

/** Schedule fields for the tool: either every_minutes or time (+ weekdays). */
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

function created(t: ScheduledTask, d: ScheduleDevice): CallToolResult {
  const how =
    t.mode === 'followup'
      ? 'On every run the thread gets the task as a message and works on it.'
      : t.mode === 'thread'
        ? 'Every run starts a new thread.'
        : 'On every run the task goes to the coordinator in the project chat.'
  return text(
    `Scheduled task created (${t.id}): "${t.title}", ${rhythmText(t)}. Next run: ${local(t.nextRunAt, d.timeZone)}. ${how}\n` +
      `It runs on ${d.id === SCHEDULE_HERE ? 'this computer' : d.name}, and only there, in the ${PRODUCT_NAME} scheduler while the app is open there (missed runs are caught up once at the next start), ` +
      `and is listed under Library › Scheduled tasks, where the user can pause, change or delete it. Tell them that briefly.`
  )
}

/** Tasks of this project on every computer. Chats without a project exist on each of them under the same ID: only the own ones. */
const projectTasks = (projectId: string): { task: HostedTask; device: ScheduleDevice }[] =>
  scheduleDevices()
    .filter((d) => projectId !== INBOX_PROJECT_ID || d.id === SCHEDULE_HERE)
    .flatMap((device) => device.tasks.filter((x) => x.projectId === projectId).map((task) => ({ task, device })))

const deviceShape = {
  device: z
    .string()
    .min(1)
    .optional()
    .describe('Computer the task runs on: name, part of the name (e.g. "Mac mini") or ID. Only when the user names one; left out = this computer. The project has to be on that computer. Times are local time there.')
}

/** Computer from the user's words, with the reason if a task can't be created there right now */
function chooseDevice(query: string | undefined): ScheduleDevice {
  const [here, ...others] = scheduleDevices()
  if (!query) return here
  const known = getRepo().listDevices()
  const own = known.find((d) => d.isSelf) ?? { id: SCHEDULE_HERE, name: here.name, hostname: here.name, tailscaleIp: null, os: null, isSelf: true, online: true, leitstandRunning: true, lastSeen: null }
  const m = resolveDevice([{ ...own, isSelf: false }, ...known.filter((d) => !d.isSelf)], query)
  if ('error' in m) throw new ToolError(m.error)
  if (m.device.id === own.id) return here
  const d = others.find((x) => x.id === m.device.id)
  if (d?.state === 'ready') return d
  if (d?.state === 'outdated') throw new ToolError(`${PRODUCT_NAME} on ${m.device.name} is too old for scheduled tasks from another computer. The user has to update it there. Nothing was created.`)
  if (d?.state === 'off') throw new ToolError(`Control by other computers is turned off on ${m.device.name} (Settings > Devices there). Nothing was created.`)
  throw new ToolError(`${m.device.name} isn't reachable right now, so the task can't be created there. Nothing was created. Offer to create it on this computer or to try again later.`)
}

async function create(input: ScheduleInput, device: string | undefined, createdBy: string, by: 'thread' | 'mcp' | 'coordinator', threadId?: string): Promise<CallToolResult> {
  const d = chooseDevice(device)
  const there = d.id !== SCHEDULE_HERE
  if (there && input.projectId === INBOX_PROJECT_ID) throw new ToolError(`This chat has no project, so its task can only run on this computer. For ${d.name} the user can create it under Library › Scheduled tasks for a project there.`)
  if (there && input.mode === 'followup') throw new ToolError(`The thread is on this computer. On ${d.name} choose target "new_thread" or "coordinator".`)
  const task = await saveScheduleOn(d.id, { ...input, newId: newId('sch') }, createdBy)
  getRepo().addEvent('schedule.created', { scheduleId: task.id, device: there ? d.name : null, by }, input.projectId, threadId)
  return created(task, d)
}

const LIST_DESCRIPTION = "Lists this project's scheduled tasks on all of the user's computers (rhythm, target, computer, next and last run, task)."
const DELETE_DESCRIPTION = 'Deletes a scheduled task of this project (e.g. when the user says "stop" or "stop checking"). id from schedule_list.'

function listTool(projectId: string): ScheduleToolDef {
  return {
    name: 'schedule_list',
    description: LIST_DESCRIPTION,
    inputSchema: {},
    handler: async () =>
      run(async () => {
        const list = projectTasks(projectId)
        return text(list.length ? list.map((x) => line(x.task, x.device)).join('\n') : 'No scheduled tasks in this project.')
      })
  }
}

function deleteTool(projectId: string): ScheduleToolDef {
  return {
    name: 'schedule_delete',
    description: DELETE_DESCRIPTION,
    inputSchema: { id: z.string().min(1) },
    handler: (async (a: { id: string }) =>
      run(async () => {
        const hit = projectTasks(projectId).find((x) => x.task.id === a.id)
        if (!hit) throw new ToolError(`No scheduled task ${a.id} in this project. Check with schedule_list.`)
        await deleteScheduleOn(hit.device.id, a.id)
        return text(`Scheduled task "${hit.task.title}" deleted.`)
      })) as ScheduleToolDef['handler']
  }
}

/** Tools in thread scope: by default this thread gets the task as a message on every run. */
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
        harness: z.enum(HARNESS_IDS as unknown as [HarnessId, ...HarnessId[]]).optional().describe('Only with new_thread: harness of the new thread (otherwise routing).'),
        ...deviceShape
      },
      handler: (async (a: Timing & { title: string; prompt: string; target?: 'this_thread' | 'new_thread' | 'coordinator'; harness?: HarnessId; device?: string }) =>
        run(async () => {
          const target = a.target ?? 'this_thread'
          if (target === 'this_thread' && !threadId) throw new ToolError('No thread scope: choose target "new_thread" or "coordinator".')
          const mode: ScheduleMode = target === 'this_thread' ? 'followup' : target === 'new_thread' ? 'thread' : 'coordinator'
          return create(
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
            a.device,
            threadId ? `thread:${threadId}` : 'mcp',
            threadId ? 'thread' : 'mcp',
            threadId ?? undefined
          )
        })) as ScheduleToolDef['handler']
    },
    listTool(projectId),
    deleteTool(projectId)
  ]
}

/** Tools in coordinator scope: the target is the project chat, a new thread per run or an existing thread. */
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
        harness: z.enum(HARNESS_IDS as unknown as [HarnessId, ...HarnessId[]]).optional().describe('Only with new_thread.'),
        ...deviceShape
      },
      handler: (async (a: Timing & { title: string; prompt: string; target?: 'coordinator' | 'new_thread' | 'thread'; thread_id?: string; harness?: HarnessId; device?: string }) =>
        run(async () => {
          const target = a.target ?? 'coordinator'
          if (target === 'thread' && !a.thread_id) throw new ToolError('target "thread" needs thread_id.')
          const mode: ScheduleMode = target === 'thread' ? 'followup' : target === 'new_thread' ? 'thread' : 'coordinator'
          return create(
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
            a.device,
            'coordinator',
            'coordinator'
          )
        })) as ScheduleToolDef['handler']
    },
    listTool(projectId),
    deleteTool(projectId)
  ]
}
