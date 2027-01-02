// Scheduled tasks across the user's computers. A task is stored on exactly one computer and only that one runs it (scheduler.ts);
// the others show it from there (handoff/peers.ts) and send changes there. It changes its computer only when asked for.
import { SCHEDULE_HERE, type HostedTask, type ScheduleDevice, type ScheduledTask, type ScheduleHost, type ScheduleInput } from '@shared/api/hub'
import { t } from '@shared/i18n'
import { INBOX_PROJECT_ID } from '@shared/types'
import { getCtx, getRepo } from '../context'
import { peers } from '../handoff/peers'
import { hullIds } from '../sync/pieces'
import { deleteSchedule, listSchedules, runScheduleNow, saveSchedule, setScheduleEnabled } from './scheduler'

const isHere = (deviceId: string | null | undefined): boolean => !deviceId || deviceId === SCHEDULE_HERE

/** This computer's tasks, also for the other computers */
export function scheduleHost(): ScheduleHost {
  const repo = getRepo()
  const hulls = hullIds(repo)
  return {
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    projects: repo
      .listProjects()
      .filter((p) => p.id !== INBOX_PROJECT_ID && !hulls.has(p.id) && !p.lockedByDevice)
      .map(({ id, name }) => ({ id, name })),
    tasks: listSchedules().map((task) => {
      const p = repo.getProject(task.projectId)
      return { ...task, projectName: p && p.id !== INBOX_PROJECT_ID ? p.name : t('No project'), waitsFor: p?.lockedByDevice ?? null }
    })
  }
}

/**
 * Older versions copied the tasks along with the project and kept a resting copy. The other computer has the real one: drop the copy,
 * otherwise it would wake up again with the project.
 */
function dropOldCopies(others: ScheduleDevice[]): void {
  const running = new Set(others.filter((d) => d.state === 'ready').flatMap((d) => d.tasks.filter((x) => !x.waitsFor && x.enabled).map((x) => x.id)))
  const repo = getRepo()
  for (const task of listSchedules()) if (running.has(task.id) && repo.getProject(task.projectId)?.lockedByDevice) deleteSchedule(task.id)
}

/** All computers with their tasks, this one first */
export function scheduleDevices(): ScheduleDevice[] {
  const others = peers()?.schedules() ?? []
  dropOldCopies(others)
  const here: ScheduleDevice = { ...scheduleHost(), id: SCHEDULE_HERE, name: getRepo().listDevices().find((d) => d.isSelf)?.name || getCtx().deviceName, state: 'ready' }
  // The last known state of an unreachable computer may be older than a move away from it
  const current = new Set([here, ...others.filter((d) => d.state === 'ready')].flatMap((d) => d.tasks.map((x) => x.id)))
  return [here, ...others.map((d) => (d.state === 'ready' ? d : { ...d, tasks: d.tasks.filter((x) => !current.has(x.id)) }))]
}

const deviceOf = (id: string): ScheduleDevice | undefined => scheduleDevices().find((d) => (isHere(id) ? d.id === SCHEDULE_HERE : d.id === id))

/** A task can only run where its project is. Says where that is instead of moving the project. */
export function assertProjectThere(deviceId: string, projectId: string): void {
  const all = scheduleDevices()
  const there = all.find((d) => (isHere(deviceId) ? d.id === SCHEDULE_HERE : d.id === deviceId))
  if (!there || there.state !== 'ready' || there.projects.some((p) => p.id === projectId)) return
  const at = all.find((d) => d.projects.some((p) => p.id === projectId))
  const name = at?.projects.find((p) => p.id === projectId)?.name ?? getRepo().getProject(projectId)?.name ?? t('The project')
  throw new Error(
    at
      ? t('“{project}” isn’t on {device}. The task can run on {other}, where the project is. For {device}, move the project there first.', { project: name, device: there.name, other: at.name })
      : t('“{project}” isn’t on {device}. Move the project there first.', { project: name, device: there.name })
  )
}

/** Every copy of a task known anywhere, also in the last known state of unreachable computers */
function copiesOf(id: string, except: string[]): { device: ScheduleDevice; enabled: boolean }[] {
  const devices = [...scheduleDevices().filter((d) => d.id === SCHEDULE_HERE), ...(peers()?.schedules() ?? [])]
  return devices.flatMap((device) => {
    const task = except.includes(device.id) ? undefined : device.tasks.find((x) => x.id === id)
    return task ? [{ device, enabled: task.enabled }] : []
  })
}

/**
 * After an interrupted move both computers have the task: only one of them may be turned on.
 * unreachable: also refuse if the other copy can't be checked right now.
 */
async function assertRunsNowhereElse(id: string, except: string[], unreachable: boolean): Promise<void> {
  // The other computer may have changed it just now: ask instead of trusting what is known here
  const silent = new Set<string>()
  for (const { device } of copiesOf(id, except)) if (!isHere(device.id) && device.state === 'ready' && !(await peers()?.reloadSchedules(device.id))) silent.add(device.id)
  for (const { device, enabled } of copiesOf(id, except)) {
    // Right after the connection broke off, the computer still counts as reachable
    const checked = device.state === 'ready' && !silent.has(device.id)
    if (!checked && unreachable) throw new Error(t('{device} has this task too and can’t be checked right now. So that it never runs twice, turn it on once {device} is reachable again.', { device: device.name }))
    if (device.state === 'ready' && enabled) throw new Error(t('This task already runs on {device}. Delete one of the two first.', { device: device.name }))
  }
}

export async function saveScheduleOn(deviceId: string | undefined, input: ScheduleInput, createdBy: string | null = null): Promise<ScheduledTask> {
  if (!input.id && input.projectId !== INBOX_PROJECT_ID) assertProjectThere(deviceId ?? SCHEDULE_HERE, input.projectId)
  const id = input.id ?? input.newId
  const at = deviceId ?? SCHEDULE_HERE
  // Saving can turn a task on as well
  if (id && input.enabled !== false && !deviceOf(at)?.tasks.find((x) => x.id === id)?.enabled) await assertRunsNowhereElse(id, [at], !!deviceId)
  return isHere(deviceId) ? saveSchedule(input, new Date(), createdBy) : peers()!.schedule(deviceId!, 'hub.schedules.save', [input])
}

export async function setScheduleEnabledOn(deviceId: string | undefined, id: string, enabled: boolean): Promise<ScheduledTask> {
  // Without a device ID the call comes from another computer, which has checked everything it can reach
  if (enabled) await assertRunsNowhereElse(id, [deviceId ?? SCHEDULE_HERE], !!deviceId)
  return isHere(deviceId) ? setScheduleEnabled(id, enabled) : peers()!.schedule(deviceId!, 'hub.schedules.setEnabled', [id, enabled])
}

export async function runScheduleOn(deviceId: string | undefined, id: string): Promise<ScheduledTask> {
  return isHere(deviceId) ? runScheduleNow(id) : peers()!.schedule(deviceId!, 'hub.schedules.runNow', [id])
}

export async function deleteScheduleOn(deviceId: string | undefined, id: string): Promise<void> {
  if (isHere(deviceId)) deleteSchedule(id)
  else await peers()!.schedule(deviceId!, 'hub.schedules.delete', [id])
}

/**
 * Give a task to another computer. The copy there is created paused under the same ID, then the one here is paused, then the one there
 * is turned on, and only then the one here is deleted. Wherever this breaks off, the task still exists and at most one computer runs it.
 * Returns whether it is turned on there.
 */
export async function moveSchedule(input: ScheduleInput, from: string, to: string): Promise<boolean> {
  const id = input.id
  if (!id) throw new Error(t('Scheduled task not found'))
  // Decide on what is true now, before anything is changed
  for (const at of [from, to]) {
    const d = deviceOf(at)
    if (d && !isHere(d.id) && d.state === 'ready' && !(await peers()?.reloadSchedules(d.id))) throw new Error(t('{device} isn’t reachable right now', { device: d.name }))
  }
  const target = deviceOf(to)
  const source = deviceOf(from)
  const task = source?.tasks.find((x) => x.id === id)
  if (!target || !source || !task) throw new Error(t('Scheduled task not found'))
  if (target === source || target.id === source.id) return (await saveScheduleOn(from, input)).enabled
  if (input.projectId !== INBOX_PROJECT_ID) assertProjectThere(to, input.projectId)
  // As the caller saw it: after an interrupted attempt the source may be paused only because of that
  const copy = target.tasks.find((x) => x.id === id)
  const enabled = input.enabled !== false || !!copy?.enabled
  if (enabled) await assertRunsNowhereElse(id, [source.id, target.id], true)
  await saveScheduleOn(to, { ...input, id: undefined, newId: id, enabled: false })
  // This computer has to know about the copy: otherwise the task could be turned on here again after a lost answer
  if (!isHere(to) && !(await peers()?.reloadSchedules(to))) throw new Error(t('{device} isn’t reachable right now', { device: target.name }))
  try {
    // Even if it seems paused: what is known here may be outdated
    await setScheduleEnabledOn(from, id, false)
  } catch (err) {
    if (!copy) await deleteScheduleOn(to, id).catch(() => undefined)
    throw new Error(t('The task stays on {source}: {error}. Check there whether it’s still turned on.', { source: source.name, error: err instanceof Error ? err.message : String(err) }))
  }
  if (enabled) {
    await setScheduleEnabledOn(to, id, true).catch((err: unknown) => {
      throw new Error(
        t('The move to {device} wasn’t confirmed: {error}. So that the task never runs twice, it’s paused on {source}. Check on {device} whether it runs, otherwise turn it on again on {source}.', {
          device: target.name,
          source: source.name,
          error: err instanceof Error ? err.message : String(err)
        })
      )
    })
  }
  await deleteScheduleOn(from, id).catch(() => {
    throw new Error(t('The task now belongs to {device}. The paused copy on {source} couldn’t be removed; please delete it there.', { device: target.name, source: source.name }))
  })
  return enabled
}

/** After a device handoff, if the user wants that: all tasks of the project follow it. Returns how many stayed behind (paused). */
export async function moveProjectSchedules(projectId: string, from: string, to: string): Promise<number> {
  for (const id of [from, to]) if (!isHere(id)) await peers()?.reloadSchedules(id)
  let left = 0
  for (const task of (deviceOf(from)?.tasks ?? []).filter((x: HostedTask) => x.projectId === projectId)) {
    await moveSchedule(task, from, to).catch((err: unknown) => {
      left++
      console.error('[zeitplan] Move failed:', err instanceof Error ? err.message : err)
    })
  }
  return left
}
