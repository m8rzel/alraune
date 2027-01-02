// Scheduled tasks: overview (next/last run, on/off, run now) and create/edit.
import { useEffect, useRef, useState } from 'react'
import { ArrowRightLeft, CalendarClock, Monitor, MonitorOff, Pencil, Play, Plus, X } from 'lucide-react'
import { SCHEDULE_HERE, SCHEDULE_MIN_INTERVAL_MINUTES, type HostedTask, type ScheduleDevice, type ScheduledTask, type ScheduleInput } from '@shared/api/hub'
import { peerInboxId } from '@shared/api/peers'
import { INBOX_PROJECT_ID, type HarnessId } from '@shared/types'
import { HeaderLead } from '../components/HeaderLead'
import { ProjectSelect, selectCls } from '../components/hub/ImportDialog'
import { HarnessChoice } from '../components/HarnessLogo'
import { Button, Empty, Field, HarnessBadge, IconButton, inputCls, Modal, Spinner, Switch, textareaCls } from '../components/ui'
import { act, run, useApi } from '../lib/api'
import { cx, relTime } from '../lib/format'
import { useStore } from '../lib/store'
import { toast } from '../lib/toast'
import { confirmDialog, Select, TimeSelect } from '../components/controls'
import { PRODUCT_NAME } from '@shared/brand'
import { localeTag, t } from '@shared/i18n'

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0]

/** Interval for "every N minutes" in readable form: 10 → "Every 10 minutes", 60 → "Hourly", 120 → "Every 2 hours". */
export function intervalLabel(n: number): string {
  if (n % 1440 === 0) return n === 1440 ? t('Every 24 hours') : t('Every {count} days', { count: n / 1440 })
  if (n % 60 === 0) return n === 60 ? t('Hourly') : t('Every {count} hours', { count: n / 60 })
  return t('Every {count} minutes', { count: n })
}

const INTERVAL_CHOICES = [5, 10, 15, 30, 60, 120, 180, 360, 720]

function rhythm(task: Pick<ScheduledTask, 'frequency' | 'time' | 'weekdays'> & { intervalMinutes?: number | null }): string {
  if (task.frequency === 'interval') return intervalLabel(task.intervalMinutes ?? 0)
  if (task.frequency === 'daily') return t('Daily at {time}', { time: task.time })
  const days = DAY_ORDER.filter((d) => task.weekdays.includes(d)).map((d) => t(DAYS[d]))
  return t('{days} at {time}', { days: days.join(', '), time: task.time })
}

/** In the time zone of the computer that runs the task, like the time of day in its rhythm */
function when(iso: string | null, timeZone: string): string {
  if (!iso) return '–'
  return new Date(iso).toLocaleString(localeTag(), { ...(timeZone ? { timeZone } : {}), weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
}

const MY_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone

/** Why the tasks of a computer can't be changed right now; null = they can */
function locked(d: ScheduleDevice): string | null {
  if (d.state === 'offline') return t('{device} isn’t reachable right now', { device: d.name })
  if (d.state === 'outdated') return t('{product} on {device} is too old for this. Please update it there.', { product: PRODUCT_NAME, device: d.name })
  if (d.state === 'off') return t('Control by other computers is turned off on {device}.', { device: d.name })
  return null
}

const hasProject = (d: ScheduleDevice | undefined, projectId: string): boolean => !!d?.projects.some((p) => p.id === projectId)

interface Edited {
  input: ScheduleInput
  /** Computer the task belongs to so far, or the suggested one for a new task */
  deviceId: string
  waitsFor?: string | null
}

function ScheduleDialog({ edited, devices, onClose, onSaved }: { edited: Edited; devices: ScheduleDevice[]; onClose: () => void; onSaved: (ok: boolean) => void }) {
  const { input: initial } = edited
  const [deviceId, setDeviceId] = useState(edited.deviceId)
  const device = devices.find((d) => d.id === deviceId)
  const deviceName = device?.name ?? ''
  const harnessList = useApi('harness.list', deviceId === SCHEDULE_HERE ? [] : [peerInboxId(deviceId)], (e) => e.type === 'harness.updated')
  const [saving, setSaving] = useState(false)
  const [v, setV] = useState<ScheduleInput>(initial)
  const moving = !!initial.id && deviceId !== edited.deviceId
  const projectThere = hasProject(device, v.projectId) || (!moving && !!initial.id && v.projectId === initial.projectId)
  const projectAt = projectThere ? undefined : devices.find((d) => d.id !== deviceId && d.state === 'ready' && hasProject(d, v.projectId))
  const projectName = devices.flatMap((d) => d.projects).find((p) => p.id === v.projectId)?.name ?? devices.flatMap((d) => d.tasks).find((x) => x.projectId === v.projectId)?.projectName
  // A project that isn't there stays visible until another one is chosen
  const projects = [...(device?.projects ?? []), ...(v.projectId && !hasProject(device, v.projectId) ? [{ id: v.projectId, name: projectName ?? '' }] : [])]
  // The thread is on the other computer only if it moved there with its project
  const threadThere = !moving || edited.waitsFor === deviceName
  const mode = v.mode === 'followup' && !threadThere ? 'coordinator' : v.mode
  const set = (patch: Partial<ScheduleInput>) => setV((x) => ({ ...x, ...patch }))
  const toggleDay = (d: number) => set({ weekdays: v.weekdays.includes(d) ? v.weekdays.filter((x) => x !== d) : [...v.weekdays, d] })
  const interval = v.frequency === 'interval'
  const minutes = v.intervalMinutes ?? 0
  const ready =
    v.projectId &&
    projectThere &&
    device?.state === 'ready' &&
    !saving &&
    v.title.trim() &&
    v.prompt.trim() &&
    (interval ? Number.isInteger(minutes) && minutes >= SCHEDULE_MIN_INTERVAL_MINUTES : /^\d{2}:\d{2}$/.test(v.time) && (v.frequency === 'daily' || v.weekdays.length > 0)) &&
    (mode !== 'followup' || !!v.targetThreadId)
  // "Message to the thread" only exists for tasks that are already attached to a thread (created from a chat)
  const modeOptions = [
    { value: 'coordinator' as ScheduleInput['mode'], label: t('Task for the coordinator (project chat)') },
    { value: 'thread' as ScheduleInput['mode'], label: t('Start a thread directly') },
    ...(initial.targetThreadId && threadThere ? [{ value: 'followup' as ScheduleInput['mode'], label: t('Message to the existing thread') }] : [])
  ]
  const submit = async () => {
    if (!ready) return
    setSaving(true)
    const input = { ...v, mode }
    const ok = moving ? await run('hub.schedules.move', input, edited.deviceId, deviceId) : await run('hub.schedules.save', input, deviceId)
    setSaving(false)
    // Also after an error the list may have changed (a move that broke off)
    onSaved(ok)
  }
  const projectField = <ProjectSelect projects={projects} value={v.projectId} onChange={(projectId) => set({ projectId })} />
  return (
    <Modal
      title={v.id ? t('Edit scheduled task') : t('New scheduled task')}
      onClose={onClose}
      width={560}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button variant="primary" disabled={!ready} onClick={() => void submit()}>
            {t('Save')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3.5">
        <div className="flex gap-3">
          <Field label={t('Title')}>
            <input className={inputCls} value={v.title} onChange={(e) => set({ title: e.target.value })} placeholder={t('e.g. Morning report')} />
          </Field>
          {devices.length > 1 && (
            <Field label={t('Device')}>
              <Select
                label={t('Device')}
                value={deviceId}
                onChange={setDeviceId}
                options={devices.map((d) => ({
                  value: d.id,
                  label: d.name,
                  icon: <StateDot device={d} />,
                  description: locked(d) ?? (d.id === SCHEDULE_HERE ? t('This computer') : t('Online')),
                  disabled: d.id === edited.deviceId ? undefined : (locked(d) ?? undefined)
                }))}
              />
            </Field>
          )}
          {devices.length <= 1 && projectField}
        </div>
        {devices.length > 1 && <div className="flex gap-3">{projectField}</div>}
        {!projectThere && v.projectId && device && (
          <div role="status" className="flex items-center gap-3 rounded-[10px] border border-line bg-raised px-3 py-2.5 text-[13px] leading-normal">
            <span className="min-w-0 flex-1">
              {projectAt
                ? t('“{project}” is on {other}, not on {device}. A task only runs where its project is.', { project: projectName ?? '', other: projectAt.name, device: deviceName })
                : t('“{project}” isn’t on {device}. Choose a project from there.', { project: projectName ?? '', device: deviceName })}
            </span>
            {projectAt && (
              <Button size="sm" className="flex-none" onClick={() => setDeviceId(projectAt.id)}>
                {t('Run on {device}', { device: projectAt.name })}
              </Button>
            )}
          </div>
        )}
        <div className="flex gap-3">
          <Field label={t('Rhythm')}>
            <Select
              label={t('Frequency')}
              value={v.frequency}
              onChange={(fr) => set({ frequency: fr, ...(fr === 'interval' && !v.intervalMinutes ? { intervalMinutes: 60 } : {}) })}
              options={[
                { value: 'interval' as ScheduleInput['frequency'], label: t('Every … minutes/hours') },
                { value: 'daily' as ScheduleInput['frequency'], label: t('Daily') },
                { value: 'weekly' as ScheduleInput['frequency'], label: t('Weekly') }
              ]}
            />
          </Field>
          {interval ? (
            <Field label={t('Interval')}>
              <Select
                label={t('Interval')}
                value={String(minutes)}
                onChange={(m) => set({ intervalMinutes: Number(m) })}
                options={[...new Set([...INTERVAL_CHOICES, ...(minutes ? [minutes] : [])])]
                  .sort((a, b) => a - b)
                  .map((n) => ({ value: String(n), label: intervalLabel(n) }))}
              />
            </Field>
          ) : (
            <Field label={t('Time')} hint={device?.timeZone && device.timeZone !== MY_ZONE ? t('Local time on {device} ({zone})', { device: deviceName, zone: device.timeZone }) : undefined}>
              <TimeSelect value={v.time} onChange={(time) => set({ time })} />
            </Field>
          )}
        </div>
        {v.frequency === 'weekly' && (
          <div role="group" aria-label={t('Weekdays')} className="flex gap-1.5">
            {DAY_ORDER.map((d) => (
              <button
                key={d}
                onClick={() => toggleDay(d)}
                className={cx('h-[30px] w-10 rounded-full border text-xs font-medium', v.weekdays.includes(d) ? 'border-ink bg-ink text-white' : 'border-[#E3E1DB] bg-white text-[#33322F] hover:bg-hover')}
              >
                {t(DAYS[d])}
              </button>
            ))}
          </div>
        )}
        <Field label={t('Run as')}>
          <Select
            label={t('Kind')}
            value={mode}
            onChange={(m) => set({ mode: m })}
            options={modeOptions}
          />
        </Field>
        {mode === 'thread' && (
          <div className="flex gap-3">
            <Field label="Harness" hint={t('Automatic = routing decides')}>
              <HarnessChoice value={v.harness ?? ''} onChange={(x) => set({ harness: (x || null) as HarnessId | null })} list={harnessList.data} autoLabel={t('Automatic')} allowUnavailable />
            </Field>
            <Field label={t('Model')} hint={t('Optional')}>
              <input className={inputCls} value={v.model ?? ''} onChange={(e) => set({ model: e.target.value })} />
            </Field>
          </div>
        )}
        <Field label={t('Task')}>
          <textarea rows={5} className={textareaCls} value={v.prompt} onChange={(e) => set({ prompt: e.target.value })} placeholder={t('What should happen each time?')} />
        </Field>
      </div>
    </Modal>
  )
}

function StateDot({ device }: { device: ScheduleDevice }) {
  return <span className="h-[7px] w-[7px] rounded-full" style={{ background: device.state === 'ready' ? 'var(--c-ok)' : device.state === 'offline' ? 'var(--c-line3)' : 'var(--c-warn)' }} />
}

/** Empty template for a new task: the open project on its computer, otherwise the first one here. */
function blankSchedule(openProject: string | null, devices: ScheduleDevice[]): Edited {
  const ready = devices.filter((d) => d.state === 'ready')
  const at = (openProject && ready.find((d) => hasProject(d, openProject))) || ready.find((d) => d.projects.length) || ready[0]
  const projectId = openProject && hasProject(at, openProject) ? openProject : (at?.projects[0]?.id ?? '')
  return { deviceId: at?.id ?? SCHEDULE_HERE, input: blankInput(projectId) }
}

function blankInput(projectId: string): ScheduleInput {
  return {
    // Fixed from the start: saving again after an error doesn't create a second task
    newId: `sch_${crypto.randomUUID().replace(/-/g, '')}`,
    projectId,
    title: '',
    frequency: 'daily',
    time: '08:00',
    weekdays: [1],
    intervalMinutes: null,
    mode: 'coordinator',
    targetThreadId: null,
    prompt: '',
    harness: null,
    model: null,
    enabled: true
  }
}

/**
 * List of scheduled tasks (own view and the library's "Scheduled tasks" tab).
 * projectId/q filter, createSignal > 0 opens "New task" (once per increment).
 */
export function ScheduleList({ projectId = 'all', q = '', createSignal = 0 }: { projectId?: string; q?: string; createSignal?: number }) {
  const s = useStore()
  const list = useApi('hub.schedules.devices', [], (e) => ['schedules.updated', 'thread.updated', 'peers.updated', 'projects.changed', 'project.updated'].includes(e.type))
  const [edit, setEdit] = useState<Edited | null>(null)
  const [running, setRunning] = useState<string | null>(null)
  const query = q.trim().toLocaleLowerCase(localeTag())
  const devices = list.data ?? []
  // The same order on every computer
  const all = devices.flatMap((device) => device.tasks.map((task) => ({ task, device }))).sort((a, b) => a.task.createdAt.localeCompare(b.task.createdAt) || a.task.id.localeCompare(b.task.id))
  const tasks = all.filter(({ task }) => (projectId === 'all' || task.projectId === projectId) && (!query || task.title.toLocaleLowerCase(localeTag()).includes(query)))
  // Only count increments after mounting (switching tabs remounts and must not reopen the dialog)
  const seenSignal = useRef(createSignal)
  const loaded = !!list.data
  useEffect(() => {
    // Only once the devices are known: the template needs a computer and its project
    if (!loaded) return
    if (createSignal > seenSignal.current) setEdit(blankSchedule(s.projectId, devices))
    seenSignal.current = createSignal
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [createSignal, loaded])

  // Next/last run change due to the tick in the main process
  useEffect(() => {
    const timer = setInterval(list.reload, 30_000)
    return () => clearInterval(timer)
  }, [list.reload])

  const runNow = async (task: HostedTask, device: ScheduleDevice) => {
    setRunning(task.id)
    const r = await act('hub.schedules.runNow', task.id, device.id)
    setRunning(null)
    list.reload()
    if (r?.lastStatus === 'error') toast.error(r.lastError ?? t('Failed'))
    else if (r) toast.success(task.mode === 'thread' ? t('Thread started') : task.mode === 'followup' ? t('Sent to the thread') : t('Sent to the coordinator'))
  }
  const remove = async (task: HostedTask, device: ScheduleDevice) => {
    if (!(await confirmDialog(t('Really delete “{title}”?', { title: task.title }), { title: t('Delete task'), confirmLabel: t('Delete'), danger: true }))) return
    await act('hub.schedules.delete', task.id, device.id)
    list.reload()
  }
  const move = async (task: HostedTask, from: ScheduleDevice, to: ScheduleDevice) => {
    setRunning(task.id)
    const on = await act('hub.schedules.move', task, from.id, to.id)
    if (on !== undefined) toast.success(on ? t('Now runs on {device}', { device: to.name }) : t('Now on {device}, still turned off', { device: to.name }))
    setRunning(null)
    list.reload()
  }
  /** Project and thread as this computer knows them; null = can't be opened from here */
  const openable = (task: HostedTask, device: ScheduleDevice): string | null => {
    if (device.id === SCHEDULE_HERE) return task.projectId
    if (device.state !== 'ready') return null
    if (task.projectId === INBOX_PROJECT_ID) return peerInboxId(device.id)
    return s.peerProjects.some((p) => p.id === task.projectId && p.device.id === device.id) ? task.projectId : null
  }

  return (
    <>
      {list.loading && !list.data && <Spinner />}
      {list.data && all.length === 0 && (
        <Empty title={t('Nothing scheduled yet')} icon={<CalendarClock size={18} />}>
          {t('Recurring tasks, e.g. a status report every morning or checking every 10 minutes whether your website is reachable. Requests like these from a chat end up here too. {product} catches up on missed runs once at the next start.', { product: PRODUCT_NAME })}
        </Empty>
      )}
      {list.data && all.length > 0 && tasks.length === 0 && <Empty title={t('No scheduled tasks found')}>{t('Change the search or project filter.')}</Empty>}
      {devices
        .filter((d) => d.state === 'outdated' || d.state === 'off')
        .map((d) => (
          <div key={d.id} role="status" className="flex items-center gap-2 rounded-[10px] border border-line bg-raised px-3 py-2.5 text-[13px] text-text2">
            <Monitor size={14} className="flex-none text-muted" /> {locked(d)}
          </div>
        ))}
          <div className="flex flex-col">
            {tasks.map(({ task, device }) => {
              const lock = locked(device)
              const projectAt = task.waitsFor ? devices.find((d) => d.id !== device.id && d.state === 'ready' && hasProject(d, task.projectId)) : undefined
              const openIn = openable(task, device)
              return (
              <div key={`${device.id}:${task.id}`} data-testid="schedule-row" className="flex items-start gap-3 border-b border-line-soft py-3.5">
                <div className="pt-0.5">
                  <Switch checked={task.enabled} disabled={!!lock} label={lock ?? (task.enabled ? t('Turn off') : t('Turn on'))} onChange={(on) => void act('hub.schedules.setEnabled', task.id, on, device.id).then(list.reload)} />
                </div>
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <div className="flex items-baseline gap-2">
                    <span className="truncate text-[14px] font-medium">{task.title}</span>
                    <span className="truncate text-xs text-muted">{task.projectName}</span>
                    {devices.length > 1 && (
                      <span data-testid="schedule-device" title={lock ?? t('Runs on {device}.', { device: device.name })} className="ml-auto flex flex-none items-center gap-1 self-center text-xs text-muted">
                        {device.state === 'offline' ? <MonitorOff size={13} /> : <Monitor size={13} />} {device.name}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 text-[13px] text-text2">
                    {rhythm(task)} ·{' '}
                    {task.mode === 'coordinator'
                      ? t('to the coordinator')
                      : task.mode === 'followup'
                        ? task.targetThreadTitle
                          ? t('Message to “{title}”', { title: task.targetThreadTitle })
                          : t('Message to a deleted thread')
                        : task.harness
                          ? t('Thread with')
                          : t('Thread (routing decides)')}
                    {task.mode === 'thread' && task.harness && <HarnessBadge harness={task.harness} />}
                  </div>
                  <div className="flex flex-wrap gap-x-4 text-xs text-muted">
                    <span>{t('Next run: {time}', { time: !task.enabled ? t('off') : task.waitsFor ? t('paused') : when(task.nextRunAt, device.timeZone) })}</span>
                    {device.timeZone && device.timeZone !== MY_ZONE && <span>{t('Local time on {device} ({zone})', { device: device.name, zone: device.timeZone })}</span>}
                    <span>
                      {t('Last run: {time}', { time: task.lastRunAt ? relTime(task.lastRunAt) : '–' })}
                      {task.lastStatus === 'error' && <span className="text-[#A33A31]" title={task.lastError ?? ''}> · {t('failed')}</span>}
                      {task.lastThreadId && openIn && (
                        <>
                          {' · '}
                          <button className="underline decoration-[#C9C7C1] underline-offset-2 hover:text-ink" onClick={() => s.openThread(openIn, task.lastThreadId!)}>
                            {t('Open thread')}
                          </button>
                        </>
                      )}
                      {task.lastRunAt && task.mode === 'coordinator' && task.lastStatus === 'ok' && openIn && (
                        <>
                          {' · '}
                          <button className="underline decoration-[#C9C7C1] underline-offset-2 hover:text-ink" onClick={() => s.openProject(openIn)}>
                            {t('Project chat')}
                          </button>
                        </>
                      )}
                    </span>
                  </div>
                  {device.state === 'offline' && <div className="text-xs text-muted">{t('{device} isn’t reachable right now. Last known state, changes are locked.', { device: device.name })}</div>}
                  {task.waitsFor && (
                    <div className="flex flex-wrap items-center gap-2 text-xs text-ink2">
                      {t('Paused: the project now runs on {device}.', { device: task.waitsFor })}
                      {projectAt && !lock && (
                        <Button size="sm" disabled={running === task.id} onClick={() => void move(task, device, projectAt)}>
                          <ArrowRightLeft size={12} /> {t('Move to {device}', { device: projectAt.name })}
                        </Button>
                      )}
                    </div>
                  )}
                  {task.lastStatus === 'error' && task.lastError && <div className="text-xs text-[#A33A31]">{task.lastError}</div>}
                </div>
                <div className="flex flex-none items-center gap-1">
                  <Button size="sm" onClick={() => void runNow(task, device)} disabled={running === task.id || !!lock || !!task.waitsFor} title={lock ?? undefined}>
                    <Play size={12} /> {t('Run now')}
                  </Button>
                  <IconButton label={t('Edit')} disabled={!!lock} onClick={() => setEdit({ input: { ...task }, deviceId: device.id, waitsFor: task.waitsFor })}>
                    <Pencil size={14} />
                  </IconButton>
                  <IconButton label={t('Delete')} disabled={!!lock} onClick={() => void remove(task, device)}>
                    <X size={15} />
                  </IconButton>
                </div>
              </div>
              )
            })}
          </div>
      {edit && (
        <ScheduleDialog
          edited={edit}
          devices={devices}
          onClose={() => setEdit(null)}
          onSaved={(ok) => {
            if (ok) setEdit(null)
            list.reload()
          }}
        />
      )}
    </>
  )
}

export function ScheduleView() {
  const s = useStore()
  const [createSignal, setCreateSignal] = useState(0)
  return (
    <main className="flex min-w-0 flex-1 flex-col">
      <div className="drag flex h-12 flex-none items-center px-4">
        <HeaderLead />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-[880px] flex-col gap-[22px] px-8 pt-2 pb-10">
          <div className="flex items-center gap-3">
            <h1 className="title-28">{t('Scheduled tasks')}</h1>
            <Button variant="primary" className="ml-auto" onClick={() => setCreateSignal((n) => n + 1)} disabled={s.projects.length + s.peerProjects.length === 0}>
              <Plus size={14} /> {t('New task')}
            </Button>
          </div>
          <ScheduleList createSignal={createSignal} />
        </div>
      </div>
    </main>
  )
}
