// Geplante Aufgaben: Übersicht (nächster/letzter Lauf, an/aus, jetzt ausführen) und Anlegen/Bearbeiten.
import { useEffect, useRef, useState } from 'react'
import { CalendarClock, Pencil, Play, Plus, X } from 'lucide-react'
import { SCHEDULE_MIN_INTERVAL_MINUTES, type ScheduledTask, type ScheduleInput } from '@shared/api/hub'
import { HARNESS_IDS, HARNESS_LABELS, type HarnessId } from '@shared/types'
import { HeaderLead } from '../components/HeaderLead'
import { ProjectSelect, selectCls } from '../components/hub/ImportDialog'
import { HarnessChoice } from '../components/HarnessLogo'
import { Button, Empty, Field, HarnessBadge, IconButton, inputCls, Modal, Spinner, Switch, textareaCls } from '../components/ui'
import { act, useApi } from '../lib/api'
import { cx, relTime } from '../lib/format'
import { useStore } from '../lib/store'
import { toast } from '../lib/toast'
import { confirmDialog, Select, TimeSelect } from '../components/controls'
import { PRODUCT_NAME } from '@shared/brand'
import { localeTag, t } from '@shared/i18n'

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0]

/** Abstand bei „alle N Minuten“ lesbar: 10 → „Alle 10 Minuten“, 60 → „Stündlich“, 120 → „Alle 2 Stunden“. */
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

function when(iso: string | null): string {
  if (!iso) return '–'
  return new Date(iso).toLocaleString(localeTag(), { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
}

function ScheduleDialog({ initial, onClose, onSaved }: { initial: ScheduleInput; onClose: () => void; onSaved: () => void }) {
  const harnessList = useApi('harness.list', [], (e) => e.type === 'harness.updated')
  const s = useStore()
  const projects = s.projects.filter((p) => !p.archived)
  const [v, setV] = useState<ScheduleInput>(initial)
  const set = (patch: Partial<ScheduleInput>) => setV((x) => ({ ...x, ...patch }))
  const toggleDay = (d: number) => set({ weekdays: v.weekdays.includes(d) ? v.weekdays.filter((x) => x !== d) : [...v.weekdays, d] })
  const interval = v.frequency === 'interval'
  const minutes = v.intervalMinutes ?? 0
  const ready =
    v.projectId &&
    v.title.trim() &&
    v.prompt.trim() &&
    (interval ? Number.isInteger(minutes) && minutes >= SCHEDULE_MIN_INTERVAL_MINUTES : /^\d{2}:\d{2}$/.test(v.time) && (v.frequency === 'daily' || v.weekdays.length > 0)) &&
    (v.mode !== 'followup' || !!v.targetThreadId)
  // „Nachricht an den Thread“ gibt es nur für Aufgaben, die schon an einem Thread hängen (aus einem Chat angelegt)
  const modeOptions = [
    { value: 'coordinator' as ScheduleInput['mode'], label: t('Task for the coordinator (project chat)') },
    { value: 'thread' as ScheduleInput['mode'], label: t('Start a thread directly') },
    ...(initial.targetThreadId ? [{ value: 'followup' as ScheduleInput['mode'], label: t('Message to the existing thread') }] : [])
  ]
  const submit = async () => {
    if (!ready) return
    const r = await act('hub.schedules.save', v)
    if (r) onSaved()
  }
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
          <ProjectSelect projects={projects} value={v.projectId} onChange={(projectId) => set({ projectId })} />
        </div>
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
            <Field label={t('Time')}>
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
            value={v.mode}
            onChange={(m) => set({ mode: m })}
            options={modeOptions}
          />
        </Field>
        {v.mode === 'thread' && (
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

/** Leere Vorlage für eine neue Aufgabe. */
function blankSchedule(s: ReturnType<typeof useStore>): ScheduleInput {
  return {
    projectId: s.projectId ?? s.projects.find((p) => !p.archived)?.id ?? '',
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
 * Liste der geplanten Aufgaben (eigene Ansicht und Reiter „Geplante Aufgaben“ der Bibliothek).
 * projectId/q filtern, createSignal > 0 öffnet „Neue Aufgabe“ (jede Erhöhung einmal).
 */
export function ScheduleList({ projectId = 'all', q = '', createSignal = 0 }: { projectId?: string; q?: string; createSignal?: number }) {
  const s = useStore()
  const list = useApi('hub.schedules.list', [null], (e) => e.type === 'schedules.updated' || e.type === 'thread.updated')
  const [edit, setEdit] = useState<ScheduleInput | null>(null)
  const [running, setRunning] = useState<string | null>(null)
  const query = q.trim().toLocaleLowerCase(localeTag())
  const all = list.data ?? []
  const tasks = all.filter((task) => (projectId === 'all' || task.projectId === projectId) && (!query || task.title.toLocaleLowerCase(localeTag()).includes(query)))
  // Nur Erhöhungen nach dem Einhängen zählen (Reiterwechsel hängt neu ein und darf den Dialog nicht wieder öffnen)
  const seenSignal = useRef(createSignal)
  useEffect(() => {
    if (createSignal > seenSignal.current) setEdit(blankSchedule(s))
    seenSignal.current = createSignal
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [createSignal])
  const projectName = (id: string) => s.projects.find((p) => p.id === id)?.name ?? ''

  // Nächster/letzter Lauf ändern sich durch den Takt im Hauptprozess
  useEffect(() => {
    const timer = setInterval(list.reload, 30_000)
    return () => clearInterval(timer)
  }, [list.reload])

  const runNow = async (task: ScheduledTask) => {
    setRunning(task.id)
    const r = await act('hub.schedules.runNow', task.id)
    setRunning(null)
    list.reload()
    if (r?.lastStatus === 'error') toast.error(r.lastError ?? t('Failed'))
    else if (r) toast.success(task.mode === 'thread' ? t('Thread started') : task.mode === 'followup' ? t('Sent to the thread') : t('Sent to the coordinator'))
  }
  const remove = async (task: ScheduledTask) => {
    if (!(await confirmDialog(t('Really delete “{title}”?', { title: task.title }), { title: t('Delete task'), confirmLabel: t('Delete'), danger: true }))) return
    await act('hub.schedules.delete', task.id)
    list.reload()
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
          <div className="flex flex-col">
            {tasks.map((task) => (
              <div key={task.id} className="flex items-start gap-3 border-b border-line-soft py-3.5">
                <div className="pt-0.5">
                  <Switch checked={task.enabled} label={task.enabled ? t('Turn off') : t('Turn on')} onChange={(on) => void act('hub.schedules.setEnabled', task.id, on).then(list.reload)} />
                </div>
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <div className="flex items-baseline gap-2">
                    <span className="truncate text-[14px] font-medium">{task.title}</span>
                    <span className="text-xs text-muted">{projectName(task.projectId)}</span>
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
                    <span>{t('Next run: {time}', { time: task.enabled ? when(task.nextRunAt) : t('off') })}</span>
                    <span>
                      {t('Last run: {time}', { time: task.lastRunAt ? relTime(task.lastRunAt) : '–' })}
                      {task.lastStatus === 'error' && <span className="text-[#A33A31]" title={task.lastError ?? ''}> · {t('failed')}</span>}
                      {task.lastThreadId && (
                        <>
                          {' · '}
                          <button className="underline decoration-[#C9C7C1] underline-offset-2 hover:text-ink" onClick={() => s.openThread(task.projectId, task.lastThreadId!)}>
                            {t('Open thread')}
                          </button>
                        </>
                      )}
                      {task.lastRunAt && task.mode === 'coordinator' && task.lastStatus === 'ok' && (
                        <>
                          {' · '}
                          <button className="underline decoration-[#C9C7C1] underline-offset-2 hover:text-ink" onClick={() => s.openProject(task.projectId)}>
                            {t('Project chat')}
                          </button>
                        </>
                      )}
                    </span>
                  </div>
                  {task.lastStatus === 'error' && task.lastError && <div className="text-xs text-[#A33A31]">{task.lastError}</div>}
                </div>
                <div className="flex flex-none items-center gap-1">
                  <Button size="sm" onClick={() => void runNow(task)} disabled={running === task.id}>
                    <Play size={12} /> {t('Run now')}
                  </Button>
                  <IconButton label={t('Edit')} onClick={() => setEdit({ ...task })}>
                    <Pencil size={14} />
                  </IconButton>
                  <IconButton label={t('Delete')} onClick={() => void remove(task)}>
                    <X size={15} />
                  </IconButton>
                </div>
              </div>
            ))}
          </div>
      {edit && (
        <ScheduleDialog
          initial={edit}
          onClose={() => setEdit(null)}
          onSaved={() => {
            setEdit(null)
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
            <Button variant="primary" className="ml-auto" onClick={() => setCreateSignal((n) => n + 1)} disabled={s.projects.length === 0}>
              <Plus size={14} /> {t('New task')}
            </Button>
          </div>
          <ScheduleList createSignal={createSignal} />
        </div>
      </div>
    </main>
  )
}
