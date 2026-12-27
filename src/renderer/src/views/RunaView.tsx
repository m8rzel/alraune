// Runa above all projects: today (talk to her, what needs you, one leaf per project), give a task, heartbeat.
import { useMemo, useRef, useState } from 'react'
import { ArrowUp, ChevronRight, FolderOpen, Mic, MoreHorizontal, Pause, Pencil, Play, Plus, Trash2 } from 'lucide-react'
import { RUNA_INTERVALS, RUNA_RIGHTS, type RunaLogEntry, type RunaMandate, type RunaOverview, type RunaSettings } from '@shared/api/runa'
import type { Project } from '@shared/types'
import { localeTag, t, tn } from '@shared/i18n'
import { useDictation } from '../components/Composer'
import { confirmDialog } from '../components/controls'
import { HeaderLead } from '../components/HeaderLead'
import { MenuButton, type MenuEntry } from '../components/Menu'
import type { FigureMood } from '../components/runa/figure'
import { MandateForm } from '../components/runa/MandateForm'
import { LeafIcon, Pick, RunaButton, Segmented } from '../components/runa/parts'
import { moodPicture, RunaFigure } from '../components/runa/RunaFigure'
import { diary, hourLabel, mandateState, moodOf, moodOfMandate, rightsInfo, takeWantedTask, useRuna } from '../components/runa/runaState'
import { Spinner } from '../components/ui'
import { act, run, useApi } from '../lib/api'
import { display } from '../lib/dictation'
import { cx } from '../lib/format'
import { useStore } from '../lib/store'

type Tab = 'today' | 'task' | 'heartbeat'
const clock = (iso: string) => new Date(iso).toLocaleTimeString(localeTag(), { hour: '2-digit', minute: '2-digit' })
const sameDay = (iso: string, day: Date) => new Date(iso).toDateString() === day.toDateString()
const isToday = (iso: string) => sameDay(iso, new Date())
const heading = 'font-display text-[27px] leading-[1.25] font-semibold tracking-[-0.01em]'

export function RunaView() {
  const s = useStore()
  const runa = useRuna()
  const [start] = useState(takeWantedTask)
  const [tab, setTab] = useState<Tab>(start ? 'task' : 'today')
  const [wanted, setWanted] = useState<string | null>(start)
  const o = runa.data
  // Without a choice: the project worked on last that she does not look after yet
  const free = s.projects
    .filter((p) => !p.archived && !p.lockedByDevice && !o?.mandates.some((m) => m.projectId === p.id))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]
  const edit = (id: string | null) => {
    setWanted(id ?? free?.id ?? null)
    setTab('task')
  }
  const tabs: [Tab, string][] = [
    ['today', t('Today')],
    ['task', t('Give a task')],
    ['heartbeat', t('Heartbeat')]
  ]
  return (
    <main className="flex min-w-0 flex-1 flex-col" data-testid="runa-view">
      <header className="drag flex h-12 flex-none items-center gap-3 border-b border-line-soft px-6">
        <HeaderLead />
        <b className="-ml-3 font-display text-[17px] font-semibold">Runa</b>
        <span role="tablist" className="no-drag ml-3 flex items-center gap-1">
          {tabs.map(([k, label]) => (
            <button
              key={k}
              role="tab"
              aria-selected={tab === k}
              onClick={() => (k === 'task' ? edit(wanted) : setTab(k))}
              className={cx('rounded-lg px-3 py-[6px] text-[13px] whitespace-nowrap', tab === k ? 'bg-active font-semibold text-ink' : 'font-medium text-muted hover:bg-hover hover:text-ink')}
            >
              {label}
            </button>
          ))}
        </span>
        {o?.nextLookAt && (
          <span className="ml-auto flex min-w-0 items-center gap-2 text-[13px] text-muted">
            <span className="h-2 w-2 flex-none rounded-full bg-accent" />
            <span className="truncate">{isToday(o.nextLookAt) ? t('Next look at {time}', { time: clock(o.nextLookAt) }) : t('Next look tomorrow at {time}', { time: clock(o.nextLookAt) })}</span>
          </span>
        )}
      </header>
      {!o ? (
        <div className="m-auto">{runa.error ? <span className="text-[13px] text-muted">{runa.error}</span> : <Spinner />}</div>
      ) : (
        <div className="@container min-h-0 flex-1 overflow-y-auto">
          {tab === 'today' && <Today o={o} projects={s.projects} onTask={edit} />}
          {tab === 'task' && <MandateForm projectId={wanted} o={o} onProject={setWanted} onSaved={() => setTab('today')} />}
          {tab === 'heartbeat' && <Heartbeat o={o} projects={s.projects} />}
        </div>
      )}
    </main>
  )
}

interface Speech {
  head: string
  text: string
}

/** What she says when nobody has asked: the most important thing first. */
function greeting(o: RunaOverview, waiting: string[], first: string): Speech {
  const h = new Date().getHours()
  const hello = h < 11 ? t('Good morning, {name}.', { name: first }) : h < 18 ? t('Hello, {name}.', { name: first }) : t('Good evening, {name}.', { name: first })
  const active = o.mandates.filter((m) => m.status === 'active').length
  const alone = active ? tn(active, 'One project goes on by itself.', '{count} projects go on by themselves.') : ''
  if (waiting.length)
    return {
      head: `${hello} ${waiting.length === 1 ? t('In {name} I need you briefly.', { name: waiting[0] }) : t('{count} projects need you.', { count: waiting.length })}`,
      text: [t('I will go on as soon as you have written in its chat.'), alone].filter(Boolean).join(' ')
    }
  if (active) return { head: `${hello} ${t('All calm.')}`, text: tn(active, 'I am staying with one project and will speak up when I need you.', 'I am staying with {count} projects and will speak up when I need you.') }
  return { head: `${hello} ${t('I am Runa.')}`, text: t('Give me a project and I will stay with it until the goal is reached. Or ask me how things stand.') }
}

/** What she says about one project. */
function about(m: RunaMandate, busy: boolean, last?: RunaLogEntry): Speech {
  if (busy) return { head: t('One moment, I am having a look.'), text: '' }
  if (m.status === 'waiting') return { head: diary(m.note).head, text: t('I will go on as soon as you have written in its chat.') }
  if (m.status === 'paused') return { head: t('I am taking a break here.'), text: last ? diary(last.text).head : '' }
  if (!last) return { head: t('I have not looked here yet.'), text: t('I will as soon as something is finished, at the latest with the next look.') }
  const d = diary(last.text)
  return { head: d.head, text: d.more || t('Until: {goal}', { goal: m.goal }) }
}

function Today({ o, projects, onTask }: { o: RunaOverview; projects: Project[]; onTask: (id: string | null) => void }) {
  const s = useStore()
  const account = useApi('ui.account', [])
  const [picked, setPicked] = useState<string | null>(null)
  const nameOf = (id: string) => projects.find((p) => p.id === id)?.name ?? ''
  const mandates = o.mandates.filter((m) => nameOf(m.projectId))
  const waiting = mandates.filter((m) => m.status === 'waiting')
  const talking = o.busy.includes('*')
  const index = mandates.findIndex((m) => m.projectId === picked)
  const chosen = mandates[index]
  const isBusy = (m: RunaMandate) => o.busy.includes(m.projectId)
  const lastOf = (id: string) => o.log.find((e) => e.projectId === id && e.kind !== 'idle' && e.kind !== 'error')

  // The last exchange of today
  const talk = o.log.filter((e) => !e.projectId && (e.kind === 'question' || e.kind === 'answer' || e.kind === 'error') && isToday(e.createdAt)).slice(0, 2)
  // Once a project needs the user or has reached its goal, that is the news, no longer her last answer
  const news = o.log.find((e) => e.kind === 'ask' || e.kind === 'reached')
  const answer = talk[0] && talk[0].kind !== 'question' && !(news && news.createdAt > talk[0].createdAt) ? talk[0] : null
  const question = !chosen && (answer || talking) ? talk.find((e) => e.kind === 'question') : undefined

  const say = (): Speech => {
    if (talking) return { head: t('One moment, I am having a look.'), text: '' }
    if (chosen) return about(chosen, isBusy(chosen), lastOf(chosen.projectId))
    if (answer?.kind === 'error') return { head: t('That did not work.'), text: answer.text }
    if (answer) return { head: diary(answer.text).head, text: diary(answer.text).more }
    if (o.busy.length) return { head: t('One moment, I am having a look.'), text: '' }
    return greeting(o, waiting.map((m) => nameOf(m.projectId)), (account.data?.fullName ?? account.data?.userName ?? t('You')).split(' ')[0])
  }
  const speech = say()
  const leaves = mandates.slice(0, 7).map((m) => mandateState(m, isBusy(m)).leaf)
  return (
    <div className="flex min-h-full flex-col @[820px]:flex-row">
      <section className="flex min-w-0 flex-1 flex-col items-center gap-4 px-6 pt-5 pb-6 @[820px]:sticky @[820px]:top-0 @[820px]:h-[calc(100dvh-48px)] @[820px]:min-h-[560px]">
        <div className="flex min-h-0 w-full flex-1 flex-col items-center justify-between gap-1 rounded-3xl bg-runa px-6 pt-8 pb-3">
          <div className="flex max-h-[55%] min-h-[124px] max-w-[540px] flex-none flex-col items-center gap-2.5 overflow-y-auto text-center" aria-live="polite" data-testid="runa-speech">
            {question && <span className="text-[13px] text-muted">{t('You: {text}', { text: question.text })}</span>}
            <h1 className={cx('selectable m-0 text-balance', heading)}>{speech.head}</h1>
            {speech.text && <p className="selectable m-0 text-[15px] leading-[1.55] text-pretty whitespace-pre-line text-text2">{speech.text}</p>}
          </div>
          <RunaFigure
            className="min-h-[300px] w-full flex-1 @[820px]:max-h-[500px]"
            mood={talking ? 'think' : chosen ? moodOfMandate(chosen, isBusy(chosen), lastOf(chosen.projectId)?.kind) : moodOf(o)}
            role={chosen?.role}
            leaves={leaves.length ? leaves : ['calm', 'calm', 'calm']}
            selected={index}
            cy={0.24}
            zoom={1.08}
          />
        </div>
        <Ask talking={talking} onSent={() => setPicked(null)} />
      </section>
      <aside className="flex flex-col gap-5 px-6 pb-6 @[820px]:w-[340px] @[820px]:flex-none @[820px]:pt-5 @[820px]:pl-0">
        {waiting.map((m) => (
          <section key={m.projectId} className="flex flex-col gap-3 rounded-2xl border border-warn-line bg-warn-bg p-4" data-testid="runa-waiting">
            <span className="flex items-center gap-2 text-[12px] font-semibold text-warn">
              <LeafIcon leaf="wait" size={16} /> {t('Needs you')}
            </span>
            <p className="selectable m-0 text-[14px] leading-[1.5]">
              <b className="font-semibold">{nameOf(m.projectId)}</b>: {diary(m.note).head}
            </p>
            <div className="flex flex-wrap gap-2">
              <RunaButton kind="blue" onClick={() => s.openProject(m.projectId)}>
                {t('Answer in the chat')}
              </RunaButton>
              <RunaButton onClick={() => void act('runa.mandate.setActive', m.projectId, true)}>{t('Go on without me')}</RunaButton>
            </div>
          </section>
        ))}
        <section className="flex flex-col gap-1.5">
          <h2 className="m-0 mb-1 font-display text-[16px] font-semibold">{t('One leaf per project')}</h2>
          {mandates.length === 0 && <p className="m-0 text-[13px] leading-[1.5] text-text2">{t('She has no task yet. In every project you can also just call her in, with “@Runa” in the chat or the “Runa” tab on the right.')}</p>}
          {mandates.map((m) => (
            <MandateCard key={m.projectId} m={m} name={nameOf(m.projectId)} busy={isBusy(m)} on={m === chosen} onPick={() => setPicked(m === chosen ? null : m.projectId)} onEdit={() => onTask(m.projectId)} />
          ))}
        </section>
        <button type="button" onClick={() => onTask(null)} className="flex min-h-11 items-center justify-center gap-2 rounded-[14px] border border-dashed border-line3 text-[14px] font-medium hover:bg-hover">
          <Plus size={16} strokeWidth={1.8} /> {t('Give a new task')}
        </button>
      </aside>
    </div>
  )
}

/** Input field to Runa: text or dictation. */
function Ask({ talking, onSent }: { talking: boolean; onSent: () => void }) {
  const [text, setText] = useState('')
  const input = useRef<HTMLTextAreaElement>(null)
  const dictation = useDictation({
    get: () => ({ text, caret: input.current?.selectionStart ?? text.length }),
    set: (next) => setText(next)
  })
  const live = display(dictation.state)
  const shown = dictation.active ? live.before + live.interim + live.after : text
  const send = async () => {
    const x = (dictation.active ? dictation.takeNow() : text).trim()
    if (!x || talking) return
    if (await run('runa.tell', x)) {
      setText('')
      onSent()
    }
    input.current?.focus()
  }
  return (
    <div className="flex w-full max-w-[640px] flex-none items-end gap-3 rounded-[18px] border border-line2 bg-surface py-3 pr-3.5 pl-[18px] shadow-[0_2px_8px_rgba(0,0,0,0.04)] focus-within:border-line3">
      <textarea
        ref={input}
        rows={1}
        value={shown}
        readOnly={dictation.active}
        aria-label={t('Message to Runa')}
        placeholder={dictation.active ? t('Speak now …') : t('Tell Runa what to take care of')}
        className="max-h-32 min-h-[34px] min-w-0 flex-1 resize-none bg-transparent py-1.5 text-[15px] leading-[1.45] outline-none placeholder:text-muted"
        style={{ fieldSizing: 'content' } as React.CSSProperties}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && dictation.active) return dictation.discard()
          if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
          e.preventDefault()
          void send()
        }}
      />
      <button
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        aria-label={dictation.listening ? t('Stop dictation') : t('Dictate')}
        title={dictation.hint ?? (dictation.listening ? t('Stop dictation') : t('Dictate'))}
        disabled={dictation.broken}
        onClick={() => (dictation.listening ? dictation.stop() : dictation.start())}
        className={cx('flex h-[34px] w-[34px] flex-none items-center justify-center rounded-[10px] text-muted hover:bg-hover hover:text-ink disabled:opacity-40', dictation.listening && 'bg-accent-soft text-accent')}
      >
        <Mic size={18} strokeWidth={1.7} />
      </button>
      <button
        type="button"
        aria-label={t('Send')}
        disabled={!shown.trim() || talking}
        onClick={() => void send()}
        className="flex h-[34px] w-[34px] flex-none items-center justify-center rounded-[10px] bg-accent text-accent-fg enabled:hover:brightness-110 disabled:opacity-35"
      >
        {talking ? <Spinner /> : <ArrowUp size={17} strokeWidth={2} />}
      </button>
    </div>
  )
}

function MandateCard({ m, name, busy, on, onPick, onEdit }: { m: RunaMandate; name: string; busy: boolean; on: boolean; onPick: () => void; onEdit: () => void }) {
  const s = useStore()
  const st = mandateState(m, busy)
  const [menu, setMenu] = useState(false)
  const end = async () => {
    if (await confirmDialog(t('Runa no longer looks after “{name}” on her own. You can still call her in.', { name }), { title: t('End the task?'), confirmLabel: t('End the task') })) void run('runa.mandate.end', m.projectId)
  }
  const items: MenuEntry[] = [
    { label: t('Open project'), icon: <FolderOpen size={15} />, onSelect: () => s.openProject(m.projectId) },
    { label: t('Change task'), icon: <Pencil size={15} />, onSelect: onEdit },
    m.status === 'active'
      ? { label: t('Pause'), icon: <Pause size={15} />, onSelect: () => void act('runa.mandate.setActive', m.projectId, false) }
      : { label: t('Go on'), icon: <Play size={15} />, onSelect: () => void act('runa.mandate.setActive', m.projectId, true) },
    { kind: 'separator' },
    { label: t('End the task'), icon: <Trash2 size={15} />, danger: true, onSelect: () => void end() }
  ]
  return (
    <div className={cx('group relative rounded-[14px] border', on ? 'border-runa-line bg-runa' : 'border-line bg-surface hover:bg-hover')} data-testid="runa-mandate">
      <button type="button" aria-pressed={on} onClick={onPick} onDoubleClick={() => s.openProject(m.projectId)} className="flex w-full items-start gap-3 rounded-[14px] px-3.5 py-3 text-left">
        <LeafIcon leaf={st.leaf} className="mt-px" />
        <span className="flex min-w-0 flex-1 flex-col gap-[3px]">
          <span className="flex items-baseline justify-between gap-2">
            <b className="truncate text-[14px] font-semibold">{name}</b>
            <span className={cx('flex-none text-[12px] text-muted', menu ? 'invisible' : 'group-has-[:focus-visible]:invisible group-hover:invisible')}>{st.label}</span>
          </span>
          <span className="line-clamp-2 text-[13px] leading-[1.4] text-text2">{m.goal}</span>
        </span>
      </button>
      <MenuButton
        label={t('More options')}
        items={items}
        width={220}
        placement="bottom-end"
        onOpenChange={setMenu}
        className={cx('absolute top-2 right-2 flex h-7 w-7 items-center justify-center rounded-lg text-muted hover:bg-active hover:text-ink', !menu && 'opacity-0 group-has-[:focus-visible]:opacity-100 group-hover:opacity-100')}
      >
        <MoreHorizontal size={16} />
      </MenuButton>
    </div>
  )
}

const DIARY_MOOD: Partial<Record<RunaLogEntry['kind'], FigureMood>> = { back: 'challenge', ask: 'need', fine: 'happy', reached: 'happy', next: 'think', answer: 'work', limit: 'sleep', error: 'sleep' }

interface Beat {
  at: string
  /** 0 = no look, 1 = looked, nothing to do, 2 = acted. */
  kind: 0 | 1 | 2
}

/** One slot per interval of her hours; what lies outside (a thread finished earlier) counts for the nearest one. */
function beatsOf(looks: RunaLogEntry[], st: RunaSettings): Beat[] {
  const span = ((st.toHour - st.fromHour + 24) % 24 || 24) * 60
  const n = span / st.intervalMinutes + 1
  const beats: Beat[] = Array.from({ length: n }, (_, k) => {
    const min = (st.fromHour * 60 + k * st.intervalMinutes) % 1440
    return { at: `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`, kind: 0 }
  })
  for (const e of looks) {
    const d = new Date(e.createdAt)
    const min = (d.getHours() * 60 + d.getMinutes() - st.fromHour * 60 + 1440) % 1440
    // Beyond the end: closer to the end of the day or to its start?
    const i = min <= span ? Math.round(min / st.intervalMinutes) : min - span < 1440 - min ? n - 1 : 0
    const kind = e.kind === 'idle' || e.kind === 'fine' ? 1 : 2
    if (kind > beats[i].kind) beats[i].kind = kind
  }
  return beats
}

function Heartbeat({ o, projects }: { o: RunaOverview; projects: Project[] }) {
  const s = useStore()
  const st = o.settings
  const save = (patch: Partial<RunaSettings>) => void act('runa.settings.save', patch)
  const yesterday = new Date(Date.now() - 86_400_000)
  const looksOn = (day: Date) => o.log.filter((e) => e.projectId && e.kind !== 'error' && sameDay(e.createdAt, day))
  // In the morning yesterday says more than an empty day
  const today = looksOn(new Date())
  const showsToday = today.length > 0 || !looksOn(yesterday).length
  const looks = showsToday ? today : looksOn(yesterday)
  const acts = looks.filter((e) => e.kind !== 'idle' && e.kind !== 'fine').length
  const beats = useMemo(() => beatsOf(looks, st), [o.log, st.fromHour, st.toHour, st.intervalMinutes])
  const entries = o.log.filter((e) => e.kind !== 'idle' && e.kind !== 'question').slice(0, 60)
  const nameOf = (id: string | null) => (id ? (projects.find((p) => p.id === id)?.name ?? '') : 'Runa')
  const hours = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => ({ value: from + i, label: hourLabel(from + i) }))
  const marks = [0, 0.25, 0.5, 0.75, 1].map((f) => beats[Math.round(f * (beats.length - 1))].at)
  const title = !looks.length
    ? t('Today she has not looked yet.')
    : showsToday
      ? tn(looks.length, 'Today she has looked once and acted {acts} times.', 'Today she has looked {count} times and acted {acts} times.', { acts })
      : tn(looks.length, 'Yesterday she looked once and acted {acts} times.', 'Yesterday she looked {count} times and acted {acts} times.', { acts })
  const h2 = 'm-0 text-[14px] leading-[1.35] font-semibold'
  const note = 'm-0 text-[13px] leading-[1.5] text-text2'
  return (
    <div className="flex min-h-full flex-col @[820px]:flex-row" data-testid="runa-heartbeat">
      <section className="flex min-w-0 flex-1 flex-col gap-[22px] px-8 py-7">
        <div className="flex flex-col gap-1.5">
          <h1 className={cx('m-0', heading)}>{title}</h1>
          <p className="m-0 text-[15px] leading-[1.55] text-text2">{t('If there was nothing new, she went straight back to sleep. That uses none of your subscription.')}</p>
        </div>
        <div className="flex flex-col gap-2.5 rounded-[20px] bg-runa px-6 pt-[22px] pb-3.5">
          <div className="flex h-[120px] items-center gap-[3px]" role="img" aria-label={t('Looks by time of day')}>
            {beats.map((b, k) => (
              <span
                key={k}
                title={b.kind ? `${b.at}, ${b.kind === 2 ? t('acted') : t('looked, nothing to do')}` : b.at}
                className={cx('flex-1 rounded-md', b.kind === 2 ? 'bg-accent' : b.kind === 1 ? 'bg-runa-bar' : 'bg-runa2')}
                // Slightly uneven like a pulse
                style={{ height: b.kind === 2 ? 84 + ((k * 13) % 35) : b.kind === 1 ? 14 + ((k * 7) % 10) : 5 }}
              />
            ))}
          </div>
          <div className="flex justify-between font-label text-[12px] text-muted">
            {marks.map((x, i) => (
              <span key={i}>{x}</span>
            ))}
          </div>
          <div className="flex flex-wrap gap-[18px] text-[12px] text-text2">
            <span className="flex items-center gap-[7px]">
              <span className="h-2.5 w-2.5 rounded-[3px] bg-accent" /> {t('acted')}
            </span>
            <span className="flex items-center gap-[7px]">
              <span className="h-2.5 w-2.5 rounded-[3px] bg-runa-bar" /> {t('looked, nothing to do')}
            </span>
          </div>
        </div>
        <section>
          <h2 className={cx(h2, 'mb-2')}>{t('Diary')}</h2>
          {entries.length === 0 && <p className="m-0 border-t border-line-soft py-3 text-[14px] text-muted">{t('Nothing in it yet.')}</p>}
          <ul className="m-0 list-none p-0">
            {entries.map((e) => (
              <li key={e.id} className="border-t border-line-soft">
                <button type="button" disabled={!e.projectId} onClick={() => e.projectId && s.openProject(e.projectId)} className="group flex w-full items-center gap-3.5 py-2.5 text-left">
                  <span className="w-[46px] flex-none font-label text-[13px] leading-[1.3] text-muted">
                    {clock(e.createdAt)}
                    {!isToday(e.createdAt) && <span className="block text-[11px]">{new Date(e.createdAt).toLocaleDateString(localeTag(), { weekday: 'short' })}</span>}
                  </span>
                  <img src={moodPicture(DIARY_MOOD[e.kind] ?? 'idle')} alt="" draggable={false} className="h-11 w-10 flex-none rounded-[10px] bg-runa object-contain" />
                  <span className="min-w-0 flex-1 text-[14px] leading-[1.45]">
                    <b className="font-semibold">{nameOf(e.projectId)}</b>
                    <br />
                    <span className="break-words">{e.kind === 'error' ? t('Did not work: {error}', { error: e.text }) : diary(e.text).head}</span>
                  </span>
                  {e.projectId && <ChevronRight size={16} strokeWidth={1.7} className="flex-none text-muted group-hover:text-ink" />}
                </button>
              </li>
            ))}
          </ul>
        </section>
      </section>
      <aside className="flex flex-col gap-[26px] border-line-soft px-6 py-7 @[820px]:sticky @[820px]:top-0 @[820px]:h-[calc(100dvh-48px)] @[820px]:w-[340px] @[820px]:flex-none @[820px]:overflow-y-auto @[820px]:border-l">
        <section className="flex flex-col gap-2.5">
          <h2 className={h2}>{t('How often does she look?')}</h2>
          <Segmented label={t('How often does she look?')} value={st.intervalMinutes} options={RUNA_INTERVALS.map((n) => ({ value: n as number, label: t('{n} min', { n }, 'runa') }))} onChange={(intervalMinutes) => save({ intervalMinutes })} />
          <p className={note}>
            {t('From {from} to {to}.', { from: '\u0001from\u0001', to: '\u0001to\u0001' }, 'runa')
              .split('\u0001')
              .map((x, i) =>
                i % 2 === 0 ? (
                  x
                ) : x === 'from' ? (
                  <Pick key={i} className="font-medium" label={t('Awake from', undefined, 'runa')} value={st.fromHour} options={hours(0, 23)} onChange={(fromHour) => save({ fromHour })} />
                ) : (
                  <Pick key={i} className="font-medium" label={t('Awake until', undefined, 'runa')} value={st.toHour} options={hours(0, 24)} onChange={(toHour) => save({ toHour })} />
                )
              )}{' '}
            {t('When a thread is finished, she wakes up at once.')}
          </p>
        </section>
        <section className="flex flex-col gap-3.5">
          <h2 className={h2}>{t('What may she do on her own?')}</h2>
          <div role="radiogroup" aria-label={t('What may she do on her own?')} className="flex flex-col gap-3.5">
            {RUNA_RIGHTS.map((r) => (
              <button key={r} type="button" role="radio" aria-checked={st.rights === r} onClick={() => save({ rights: r })} className="flex items-start gap-3 text-left">
                <span className={cx('mt-px h-[18px] w-[18px] flex-none rounded-full', st.rights === r ? 'border-[5.5px] border-accent bg-white' : 'border-[1.5px] border-faint')} />
                <span className="flex flex-col text-[14px] leading-[1.4]">
                  <b className="font-semibold">{rightsInfo(r).name}</b>
                  <span className="text-[13px] text-text2">{rightsInfo(r).text}</span>
                </span>
              </button>
            ))}
          </div>
        </section>
        <section className="flex flex-col gap-2.5">
          <div className="flex items-baseline justify-between gap-3 text-[14px]">
            <h2 className={h2}>{t('At most per day')}</h2>
            <Pick label={t('At most per day')} value={st.maxRunsPerDay} options={[...new Set([5, 10, 20, 40, 80, st.maxRunsPerDay])].sort((a, b) => a - b).map((n) => ({ value: n, label: tn(n, 'One check', '{count} checks') }))} onChange={(maxRunsPerDay) => save({ maxRunsPerDay })} />
          </div>
          <div className="h-2 overflow-hidden rounded-[4px] bg-line" role="img" aria-label={t('Used today: {n} of {max}', { n: o.runsToday, max: st.maxRunsPerDay })}>
            <div className="h-2 rounded-[4px] bg-accent" style={{ width: `${Math.min(100, (o.runsToday / st.maxRunsPerDay) * 100)}%` }} />
          </div>
          <p className={note}>
            {t('Used today: {n} of {max}', { n: o.runsToday, max: st.maxRunsPerDay })}. {t('Once the limit is reached, she sleeps until tomorrow and notes it in her diary.')}
          </p>
        </section>
        <div className="mt-auto flex items-center gap-3.5 rounded-2xl bg-runa py-2.5 pr-4 pl-2.5">
          <img src={moodPicture('sleep')} alt="" draggable={false} className="h-[102px] w-[92px] flex-none object-contain" />
          <p className={note}>{t('At night she sleeps in her pot. What finishes in the meantime, she looks at in the morning.')}</p>
        </div>
      </aside>
    </div>
  )
}
