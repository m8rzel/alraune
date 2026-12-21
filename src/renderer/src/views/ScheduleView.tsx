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

const DAYS = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa']
const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0]

/** Abstand bei „alle N Minuten“ lesbar: 10 → „Alle 10 Minuten“, 60 → „Stündlich“, 120 → „Alle 2 Stunden“. */
export function intervalLabel(n: number): string {
  if (n % 1440 === 0) return n === 1440 ? 'Alle 24 Stunden' : `Alle ${n / 1440} Tage`
  if (n % 60 === 0) return n === 60 ? 'Stündlich' : `Alle ${n / 60} Stunden`
  return `Alle ${n} Minuten`
}

const INTERVAL_CHOICES = [5, 10, 15, 30, 60, 120, 180, 360, 720]

function rhythm(t: Pick<ScheduledTask, 'frequency' | 'time' | 'weekdays'> & { intervalMinutes?: number | null }): string {
  if (t.frequency === 'interval') return intervalLabel(t.intervalMinutes ?? 0)
  if (t.frequency === 'daily') return `Täglich um ${t.time}`
  const days = DAY_ORDER.filter((d) => t.weekdays.includes(d)).map((d) => DAYS[d])
  return `${days.join(', ')} um ${t.time}`
}

function when(iso: string | null): string {
  if (!iso) return '–'
  return new Date(iso).toLocaleString('de-DE', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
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
    { value: 'coordinator' as ScheduleInput['mode'], label: 'Auftrag an den Koordinator (Projekt-Chat)' },
    { value: 'thread' as ScheduleInput['mode'], label: 'Direkt einen Thread starten' },
    ...(initial.targetThreadId ? [{ value: 'followup' as ScheduleInput['mode'], label: 'Nachricht an den bisherigen Thread' }] : [])
  ]
  const submit = async () => {
    if (!ready) return
    const r = await act('hub.schedules.save', v)
    if (r) onSaved()
  }
  return (
    <Modal
      title={v.id ? 'Geplante Aufgabe bearbeiten' : 'Neue geplante Aufgabe'}
      onClose={onClose}
      width={560}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Abbrechen
          </Button>
          <Button variant="primary" disabled={!ready} onClick={() => void submit()}>
            Speichern
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3.5">
        <div className="flex gap-3">
          <Field label="Titel">
            <input className={inputCls} value={v.title} onChange={(e) => set({ title: e.target.value })} placeholder="z. B. Morgenbericht" />
          </Field>
          <ProjectSelect projects={projects} value={v.projectId} onChange={(projectId) => set({ projectId })} />
        </div>
        <div className="flex gap-3">
          <Field label="Rhythmus">
            <Select
              label="Häufigkeit"
              value={v.frequency}
              onChange={(fr) => set({ frequency: fr, ...(fr === 'interval' && !v.intervalMinutes ? { intervalMinutes: 60 } : {}) })}
              options={[
                { value: 'interval' as ScheduleInput['frequency'], label: 'Alle … Minuten/Stunden' },
                { value: 'daily' as ScheduleInput['frequency'], label: 'Täglich' },
                { value: 'weekly' as ScheduleInput['frequency'], label: 'Wöchentlich' }
              ]}
            />
          </Field>
          {interval ? (
            <Field label="Abstand">
              <Select
                label="Abstand"
                value={String(minutes)}
                onChange={(m) => set({ intervalMinutes: Number(m) })}
                options={[...new Set([...INTERVAL_CHOICES, ...(minutes ? [minutes] : [])])]
                  .sort((a, b) => a - b)
                  .map((n) => ({ value: String(n), label: intervalLabel(n) }))}
              />
            </Field>
          ) : (
            <Field label="Uhrzeit">
              <TimeSelect value={v.time} onChange={(t) => set({ time: t })} />
            </Field>
          )}
        </div>
        {v.frequency === 'weekly' && (
          <div role="group" aria-label="Wochentage" className="flex gap-1.5">
            {DAY_ORDER.map((d) => (
              <button
                key={d}
                onClick={() => toggleDay(d)}
                className={cx('h-[30px] w-10 rounded-full border text-xs font-medium', v.weekdays.includes(d) ? 'border-ink bg-ink text-white' : 'border-[#E3E1DB] bg-white text-[#33322F] hover:bg-hover')}
              >
                {DAYS[d]}
              </button>
            ))}
          </div>
        )}
        <Field label="Ausführen als">
          <Select
            label="Art"
            value={v.mode}
            onChange={(m) => set({ mode: m })}
            options={modeOptions}
          />
        </Field>
        {v.mode === 'thread' && (
          <div className="flex gap-3">
            <Field label="Harness" hint="Automatisch = Routing entscheidet">
              <HarnessChoice value={v.harness ?? ''} onChange={(x) => set({ harness: (x || null) as HarnessId | null })} list={harnessList.data} autoLabel="Automatisch" allowUnavailable />
            </Field>
            <Field label="Modell" hint="Optional">
              <input className={inputCls} value={v.model ?? ''} onChange={(e) => set({ model: e.target.value })} />
            </Field>
          </div>
        )}
        <Field label="Auftrag">
          <textarea rows={5} className={textareaCls} value={v.prompt} onChange={(e) => set({ prompt: e.target.value })} placeholder="Was soll jedes Mal passieren?" />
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
  const query = q.trim().toLocaleLowerCase('de')
  const all = list.data ?? []
  const tasks = all.filter((t) => (projectId === 'all' || t.projectId === projectId) && (!query || t.title.toLocaleLowerCase('de').includes(query)))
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
    const t = setInterval(list.reload, 30_000)
    return () => clearInterval(t)
  }, [list.reload])

  const runNow = async (t: ScheduledTask) => {
    setRunning(t.id)
    const r = await act('hub.schedules.runNow', t.id)
    setRunning(null)
    list.reload()
    if (r?.lastStatus === 'error') toast.error(r.lastError ?? 'Fehlgeschlagen')
    else if (r) toast.success(t.mode === 'thread' ? 'Thread gestartet' : t.mode === 'followup' ? 'An den Thread geschickt' : 'An den Koordinator geschickt')
  }
  const remove = async (t: ScheduledTask) => {
    if (!(await confirmDialog(`„${t.title}“ wirklich löschen?`, { title: 'Aufgabe löschen', confirmLabel: 'Löschen', danger: true }))) return
    await act('hub.schedules.delete', t.id)
    list.reload()
  }

  return (
    <>
      {list.loading && !list.data && <Spinner />}
      {list.data && all.length === 0 && (
        <Empty title="Noch nichts geplant" icon={<CalendarClock size={18} />}>
          Wiederkehrende Aufträge, z. B. jeden Morgen einen Statusbericht oder alle 10 Minuten prüfen, ob deine Website erreichbar ist. Bitten wie diese aus einem Chat landen ebenfalls hier. Verpasste Läufe holt {PRODUCT_NAME} beim nächsten Start einmal nach.
        </Empty>
      )}
      {list.data && all.length > 0 && tasks.length === 0 && <Empty title="Keine geplanten Aufgaben gefunden">Suche oder Projektfilter ändern.</Empty>}
          <div className="flex flex-col">
            {tasks.map((t) => (
              <div key={t.id} className="flex items-start gap-3 border-b border-line-soft py-3.5">
                <div className="pt-0.5">
                  <Switch checked={t.enabled} label={t.enabled ? 'Ausschalten' : 'Einschalten'} onChange={(on) => void act('hub.schedules.setEnabled', t.id, on).then(list.reload)} />
                </div>
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <div className="flex items-baseline gap-2">
                    <span className="truncate text-[14px] font-medium">{t.title}</span>
                    <span className="text-xs text-muted">{projectName(t.projectId)}</span>
                  </div>
                  <div className="flex items-center gap-1.5 text-[13px] text-text2">
                    {rhythm(t)} ·{' '}
                    {t.mode === 'coordinator'
                      ? 'an den Koordinator'
                      : t.mode === 'followup'
                        ? t.targetThreadTitle
                          ? `Nachricht an „${t.targetThreadTitle}“`
                          : 'Nachricht an einen gelöschten Thread'
                        : t.harness
                          ? 'Thread mit'
                          : 'Thread (Routing entscheidet)'}
                    {t.mode === 'thread' && t.harness && <HarnessBadge harness={t.harness} />}
                  </div>
                  <div className="flex flex-wrap gap-x-4 text-xs text-muted">
                    <span>Nächster Lauf: {t.enabled ? when(t.nextRunAt) : 'aus'}</span>
                    <span>
                      Letzter Lauf: {t.lastRunAt ? relTime(t.lastRunAt) : '–'}
                      {t.lastStatus === 'error' && <span className="text-[#A33A31]" title={t.lastError ?? ''}> · fehlgeschlagen</span>}
                      {t.lastThreadId && (
                        <>
                          {' · '}
                          <button className="underline decoration-[#C9C7C1] underline-offset-2 hover:text-ink" onClick={() => s.openThread(t.projectId, t.lastThreadId!)}>
                            Thread öffnen
                          </button>
                        </>
                      )}
                      {t.lastRunAt && t.mode === 'coordinator' && t.lastStatus === 'ok' && (
                        <>
                          {' · '}
                          <button className="underline decoration-[#C9C7C1] underline-offset-2 hover:text-ink" onClick={() => s.openProject(t.projectId)}>
                            Projekt-Chat
                          </button>
                        </>
                      )}
                    </span>
                  </div>
                  {t.lastStatus === 'error' && t.lastError && <div className="text-xs text-[#A33A31]">{t.lastError}</div>}
                </div>
                <div className="flex flex-none items-center gap-1">
                  <Button size="sm" onClick={() => void runNow(t)} disabled={running === t.id}>
                    <Play size={12} /> Jetzt ausführen
                  </Button>
                  <IconButton label="Bearbeiten" onClick={() => setEdit({ ...t })}>
                    <Pencil size={14} />
                  </IconButton>
                  <IconButton label="Löschen" onClick={() => void remove(t)}>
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
            <h1 className="title-28">Geplante Aufgaben</h1>
            <Button variant="primary" className="ml-auto" onClick={() => setCreateSignal((n) => n + 1)} disabled={s.projects.length === 0}>
              <Plus size={14} /> Neue Aufgabe
            </Button>
          </div>
          <ScheduleList createSignal={createSignal} />
        </div>
      </div>
    </main>
  )
}
