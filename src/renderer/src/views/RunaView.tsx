// Runa above all projects: today (talk to her, what needs you, her projects), give a task, heartbeat.
import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowUp, Pause, Pencil, Play, Trash2 } from 'lucide-react'
import { RUNA_INTERVALS, type RunaLogEntry, type RunaMandate, type RunaOverview, type RunaRole, type RunaSettings } from '@shared/api/runa'
import { HARNESS_IDS, HARNESS_LABELS, type HarnessId, type Project } from '@shared/types'
import { localeTag, t, tn } from '@shared/i18n'
import { confirmDialog, Select } from '../components/controls'
import { HeaderLead } from '../components/HeaderLead'
import { MandateForm } from '../components/runa/MandateForm'
import { RunaFigure } from '../components/runa/RunaFigure'
import { mandateState, moodOf, takeWantedTask, useRuna } from '../components/runa/runaState'
import { Button, Field, IconButton, ProjectIcon, Spinner } from '../components/ui'
import { act, run } from '../lib/api'
import { cx, relTime } from '../lib/format'
import { useStore } from '../lib/store'

type Tab = 'today' | 'task' | 'heartbeat'
const clock = (iso: string) => new Date(iso).toLocaleTimeString(localeTag(), { hour: '2-digit', minute: '2-digit' })
const isToday = (iso: string) => new Date(iso).toDateString() === new Date().toDateString()

export function RunaView() {
  const s = useStore()
  const runa = useRuna()
  const [start] = useState(takeWantedTask)
  const [tab, setTab] = useState<Tab>(start ? 'task' : 'today')
  const [projectId, setProjectId] = useState<string | null>(start)
  const o = runa.data
  const edit = (id: string | null) => {
    setProjectId(id)
    setTab('task')
  }
  const tabs: [Tab, string][] = [
    ['today', t('Today')],
    ['task', t('Give a task')],
    ['heartbeat', t('Heartbeat')]
  ]
  return (
    <main className="flex min-w-0 flex-1 flex-col" data-testid="runa-view">
      <header className="drag flex h-12 flex-none items-center gap-1 px-3">
        <HeaderLead />
        <span className="px-1.5 text-[14px] font-medium">Runa</span>
        <span role="tablist" className="no-drag ml-2 flex items-center gap-0.5">
          {tabs.map(([k, label]) => (
            <button
              key={k}
              role="tab"
              aria-selected={tab === k}
              onClick={() => (k === 'task' ? edit(projectId) : setTab(k))}
              className={cx('rounded-lg px-2.5 py-1.5 text-[13px] transition-colors', tab === k ? 'bg-active font-medium text-ink' : 'text-muted hover:bg-hover hover:text-ink')}
            >
              {label}
            </button>
          ))}
        </span>
        {o?.nextLookAt && <span className="ml-auto truncate px-2 text-[12px] text-muted">{isToday(o.nextLookAt) ? t('Next look at {time}', { time: clock(o.nextLookAt) }) : t('Next look tomorrow at {time}', { time: clock(o.nextLookAt) })}</span>}
      </header>
      {!o ? (
        <div className="m-auto">{runa.error ? <span className="text-[13px] text-muted">{runa.error}</span> : <Spinner />}</div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          {tab === 'today' && <Today o={o} projects={s.projects} onTask={edit} />}
          {tab === 'task' && <Task o={o} projectId={projectId} onProject={setProjectId} onSaved={() => setTab('today')} />}
          {tab === 'heartbeat' && <Heartbeat o={o} projects={s.projects} />}
        </div>
      )}
    </main>
  )
}

/** What she says when nobody has asked: the most important thing first. */
function greeting(o: RunaOverview, waiting: number): { head: string; text: string } {
  if (o.busy.length) return { head: t('One moment, I am having a look.'), text: '' }
  if (waiting) return { head: tn(waiting, 'One project needs you.', '{count} projects need you.'), text: t('I will go on as soon as you have written in its chat.') }
  const active = o.mandates.filter((m) => m.status === 'active').length
  if (active) return { head: t('All calm.'), text: tn(active, 'I am staying with one project and will speak up when I need you.', 'I am staying with {count} projects and will speak up when I need you.') }
  return { head: t('Hello, I am Runa.'), text: t('Give me a project and I will stay with it until the goal is reached. Or ask me how things stand.') }
}

function Today({ o, projects, onTask }: { o: RunaOverview; projects: Project[]; onTask: (id: string | null) => void }) {
  const s = useStore()
  const [text, setText] = useState('')
  const input = useRef<HTMLTextAreaElement>(null)
  const waiting = o.mandates.filter((m) => m.status === 'waiting')
  const talking = o.busy.includes('*')
  // The last exchange of today
  const talk = o.log.filter((e) => !e.projectId && (e.kind === 'question' || e.kind === 'answer' || e.kind === 'error') && isToday(e.createdAt)).slice(0, 2)
  // Once a project needs the user or has reached its goal, that is the news, no longer her last answer
  const news = o.log.find((e) => e.kind === 'ask' || e.kind === 'reached')
  const answer = talk[0] && talk[0].kind !== 'question' && !(news && news.createdAt > talk[0].createdAt) ? talk[0] : null
  const question = answer || talking ? talk.find((e) => e.kind === 'question') : undefined
  const g = greeting(o, waiting.length)
  const [first, ...rest] = (answer?.text ?? '').split('\n')
  const nameOf = (id: string) => projects.find((p) => p.id === id)?.name ?? ''
  const send = async () => {
    const x = text.trim()
    if (!x || talking) return
    if (await run('runa.tell', x)) setText('')
    input.current?.focus()
  }
  return (
    <div className="mx-auto flex w-full max-w-[1040px] flex-wrap items-start gap-x-10 gap-y-8 px-8 pt-4 pb-10">
      <div className="flex min-w-[320px] flex-1 basis-[380px] flex-col items-center gap-4">
        <RunaFigure className="h-[360px] w-full max-w-[420px]" mood={moodOf(o)} leaves={o.mandates.length ? o.mandates.slice(0, 7).map((m) => mandateState(m, o.busy.includes(m.projectId)).leaf) : ['calm', 'calm', 'calm']} />
        <div className="flex w-full max-w-[440px] flex-col gap-1.5 text-center" aria-live="polite" data-testid="runa-speech">
          {question && <span className="text-[12.5px] text-muted">{t('You: {text}', { text: question.text })}</span>}
          <span className="title-20">{talking ? t('One moment, I am having a look.') : answer ? (answer.kind === 'error' ? t('That did not work.') : first) : g.head}</span>
          {!talking && <span className="selectable text-[14px] leading-[1.55] whitespace-pre-line text-text2">{answer ? (answer.kind === 'error' ? answer.text : rest.join('\n')) : g.text}</span>}
        </div>
        <div className="flex w-full max-w-[440px] items-end gap-2 rounded-2xl border border-line3 bg-surface px-3 py-2 focus-within:border-accent">
          <textarea
            ref={input}
            rows={1}
            value={text}
            aria-label={t('Message to Runa')}
            placeholder={t('Ask Runa or have her pass something on …')}
            className="max-h-32 min-h-[28px] flex-1 resize-none bg-transparent py-1 text-[14px] leading-[1.4] outline-none placeholder:text-faint"
            style={{ fieldSizing: 'content' } as React.CSSProperties}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
              e.preventDefault()
              void send()
            }}
          />
          <button type="button" aria-label={t('Send')} disabled={!text.trim() || talking} onClick={() => void send()} className="flex h-8 w-8 flex-none items-center justify-center rounded-full bg-accent text-accent-fg disabled:opacity-40">
            {talking ? <Spinner /> : <ArrowUp size={16} />}
          </button>
        </div>
      </div>
      <div className="flex min-w-[320px] flex-1 basis-[420px] flex-col gap-6 pt-4">
        {waiting.map((m) => (
          <div key={m.projectId} className="flex flex-col gap-2.5 rounded-2xl border border-warn-line bg-warn-bg px-4 py-3.5" data-testid="runa-waiting">
            <span className="text-[12.5px] text-muted">{t('{name} needs you', { name: nameOf(m.projectId) })}</span>
            <span className="selectable text-[14.5px] leading-[1.5]">{m.note}</span>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="primary" onClick={() => s.openProject(m.projectId)}>
                {t('Answer in the chat')}
              </Button>
              <Button size="sm" onClick={() => void act('runa.mandate.setActive', m.projectId, true)}>
                {t('Go on without me')}
              </Button>
            </div>
          </div>
        ))}
        <section className="flex flex-col">
          <h2 className="pb-1 text-[13px] font-medium">{t('One leaf per project')}</h2>
          {o.mandates.length === 0 && <p className="py-2 text-[13.5px] leading-[1.55] text-muted">{t('She has no task yet. In every project you can also just call her in, with “@Runa” in the chat or the “Runa” tab on the right.')}</p>}
          {o.mandates.map((m) => (
            <MandateRow key={m.projectId} m={m} project={projects.find((p) => p.id === m.projectId)} busy={o.busy.includes(m.projectId)} onEdit={() => onTask(m.projectId)} />
          ))}
          <Button className="mt-3 w-fit" onClick={() => onTask(null)}>
            {t('Give a new task')}
          </Button>
        </section>
      </div>
    </div>
  )
}

const LEAF = { work: 'bg-run', calm: 'bg-run/45', wait: 'bg-wait', done: 'bg-accent' }

function MandateRow({ m, project, busy, onEdit }: { m: RunaMandate; project?: Project; busy: boolean; onEdit: () => void }) {
  const s = useStore()
  if (!project) return null
  const st = mandateState(m, busy)
  const end = async () => {
    if (await confirmDialog(t('Runa no longer looks after “{name}” on her own. You can still call her in.', { name: project.name }), { title: t('End the task?'), confirmLabel: t('End the task') })) void run('runa.mandate.end', project.id)
  }
  return (
    <div className="group flex items-center gap-3 border-b border-line-soft py-3 last:border-b-0" data-testid="runa-mandate">
      <button type="button" className="flex min-w-0 flex-1 items-center gap-3 text-left" onClick={() => s.openProject(project.id)}>
        <ProjectIcon name={project.name} color={project.color} id={project.id} size={28} />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex items-center gap-2 text-[14px]">
            <span className="truncate font-medium">{project.name}</span>
            <span className={cx('h-2 w-2 flex-none rounded-full rounded-tl-none', LEAF[st.leaf])} aria-hidden />
            <span className="flex-none text-[12.5px] text-muted">{st.label}</span>
          </span>
          <span className="truncate text-[12.5px] text-muted">{t('Until: {goal}', { goal: m.goal })}</span>
        </span>
      </button>
      <span className="flex flex-none opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
        <IconButton label={m.status === 'active' ? t('Pause') : t('Go on')} onClick={() => void act('runa.mandate.setActive', m.projectId, m.status !== 'active')}>
          {m.status === 'active' ? <Pause size={14} /> : <Play size={14} />}
        </IconButton>
        <IconButton label={t('Change')} onClick={onEdit}>
          <Pencil size={14} />
        </IconButton>
        <IconButton label={t('End the task')} onClick={() => void end()}>
          <Trash2 size={14} />
        </IconButton>
      </span>
    </div>
  )
}

function Task({ o, projectId, onProject, onSaved }: { o: RunaOverview; projectId: string | null; onProject: (id: string) => void; onSaved: () => void }) {
  const [role, setRole] = useState<RunaRole>('review')
  return (
    <div className="mx-auto flex w-full max-w-[1040px] flex-wrap items-start gap-x-10 gap-y-6 px-8 pt-4 pb-10">
      <div className="min-w-[320px] flex-1 basis-[520px]">
        <MandateForm projectId={projectId} mandates={o.mandates} onProject={onProject} onRole={setRole} onSaved={onSaved} />
      </div>
      <RunaFigure className="top-4 h-[360px] min-w-[280px] flex-1 basis-[300px] md:sticky" mood="idle" role={role} leaves={['work']} />
    </div>
  )
}

function logText(e: RunaLogEntry): string {
  if (e.kind === 'error') return t('Did not work: {error}', { error: e.text })
  return e.text
}

function Heartbeat({ o, projects }: { o: RunaOverview; projects: Project[] }) {
  const save = (patch: Partial<RunaSettings>) => void act('runa.settings.save', patch)
  const st = o.settings
  const acted = o.log.filter((e) => e.kind !== 'idle' && e.kind !== 'question')
  const looksToday = o.log.filter((e) => e.projectId && isToday(e.createdAt))
  const didToday = looksToday.filter((e) => e.kind !== 'idle' && e.kind !== 'fine')
  const nameOf = (id: string | null) => (id ? (projects.find((p) => p.id === id)?.name ?? '') : 'Runa')
  const hours = Array.from({ length: 25 }, (_, h) => ({ value: String(h), label: `${String(h).padStart(2, '0')}:00` }))
  const bars = useMemo(() => {
    const slots = Array.from({ length: 48 }, () => 0)
    for (const e of looksToday) {
      const d = new Date(e.createdAt)
      const i = d.getHours() * 2 + (d.getMinutes() >= 30 ? 1 : 0)
      slots[i] = Math.max(slots[i], e.kind === 'idle' ? 1 : 2)
    }
    return slots
  }, [o.log])
  return (
    <div className="mx-auto flex w-full max-w-[1040px] flex-wrap items-start gap-x-10 gap-y-8 px-8 pt-4 pb-10" data-testid="runa-heartbeat">
      <div className="flex min-w-[320px] flex-1 basis-[520px] flex-col gap-6">
        <div className="flex flex-col gap-1.5">
          <span className="title-20">{looksToday.length ? t('Today she has looked {looks} times and acted {acts} times.', { looks: looksToday.length, acts: didToday.length }) : t('Today she has not looked yet.')}</span>
          <span className="text-[13.5px] leading-[1.55] text-muted">{t('She first compares whether anything has changed. If not, she goes on sleeping, and that uses none of your subscription.')}</span>
        </div>
        <div role="img" aria-label={t('Looks today by time of day')} className="flex flex-col gap-1.5">
          <div className="flex h-16 items-end gap-[3px]">
            {bars.map((v, i) => (
              <span key={i} className={cx('flex-1 rounded-t-[3px]', v === 2 ? 'bg-accent' : v === 1 ? 'bg-faint' : 'bg-line')} style={{ height: v === 2 ? '100%' : v === 1 ? '40%' : 3 }} />
            ))}
          </div>
          <div className="flex justify-between text-[11px] text-muted tabular-nums">
            {['00:00', '06:00', '12:00', '18:00', '24:00'].map((x) => (
              <span key={x}>{x}</span>
            ))}
          </div>
          <div className="flex gap-4 text-[12px] text-muted">
            <span className="flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-[2px] bg-accent" /> {t('really looked')}
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-[2px] bg-faint" /> {t('nothing new')}
            </span>
          </div>
        </div>
        <section className="flex flex-col">
          <h2 className="pb-1 text-[13px] font-medium">{t('Diary')}</h2>
          {acted.length === 0 && <p className="py-2 text-[13.5px] text-muted">{t('Nothing in it yet.')}</p>}
          {acted.slice(0, 60).map((e) => (
            <div key={e.id} className="flex gap-3 border-b border-line-soft py-2.5 text-[13.5px] leading-[1.5] last:border-b-0">
              <span className="w-24 flex-none text-[12.5px] leading-[1.6] text-muted tabular-nums">{isToday(e.createdAt) ? clock(e.createdAt) : relTime(e.createdAt)}</span>
              <span className="flex min-w-0 flex-col">
                <span className="text-[12.5px] text-muted">{nameOf(e.projectId)}</span>
                <span className="selectable break-words whitespace-pre-line">{logText(e)}</span>
              </span>
            </div>
          ))}
        </section>
      </div>
      <div className="flex min-w-[280px] flex-1 basis-[300px] flex-col gap-4 rounded-2xl bg-raised p-5">
        <Field label={t('How often does she look?')} hint={t('When a thread is finished, she wakes up by herself.')}>
          <Select label={t('How often does she look?')} value={String(st.intervalMinutes)} onChange={(n) => save({ intervalMinutes: Number(n) })} options={RUNA_INTERVALS.map((n) => ({ value: String(n), label: t('Every {count} minutes', { count: n }) }))} />
        </Field>
        <div className="flex gap-3">
          <Field label={t('Awake from', undefined, 'runa')}>
            <Select label={t('Awake from', undefined, 'runa')} value={String(st.fromHour)} onChange={(h) => save({ fromHour: Number(h) })} options={hours.slice(0, 24)} />
          </Field>
          <Field label={t('until', undefined, 'runa')}>
            <Select label={t('until', undefined, 'runa')} value={String(st.toHour)} onChange={(h) => save({ toHour: Number(h) })} options={hours} />
          </Field>
        </div>
        <Field label={t('At most on her own per day')} hint={t('Used today: {n}. When you call her in, it does not count.', { n: o.runsToday })}>
          <Select label={t('At most on her own per day')} value={String(st.maxRunsPerDay)} onChange={(n) => save({ maxRunsPerDay: Number(n) })} options={[...new Set([5, 10, 20, 40, 80, st.maxRunsPerDay])].sort((a, b) => a - b).map((n) => ({ value: String(n), label: tn(n, 'One look', '{count} looks') }))} />
        </Field>
        <Field label={t('Checks with')} hint={t('Automatic = a different one than the one that did the work, if you have one. Two heads miss less.')}>
          <Select label={t('Checks with')} value={st.harness ?? ''} onChange={(h) => save({ harness: (h || null) as HarnessId | null })} options={[{ value: '', label: t('Automatic') }, ...HARNESS_IDS.map((h) => ({ value: h as string, label: HARNESS_LABELS[h] }))]} />
        </Field>
      </div>
    </div>
  )
}
