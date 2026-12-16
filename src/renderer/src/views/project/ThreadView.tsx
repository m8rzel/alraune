import { useEffect, useMemo, useRef, useState } from 'react'
import { Bell, Check, ChevronDown, ChevronLeft, ChevronRight, GitBranch, Info, Play, Square, Wrench } from 'lucide-react'
import type { HarnessId, HarnessInfo, Message } from '@shared/types'
import { HARNESS_LABELS, THREAD_STATUS_LABELS } from '@shared/types'
import { Composer } from '../../components/Composer'
import { DecisionCard } from '../../components/DecisionCard'
import { HarnessLoginCard, useLoginHints, useLoginRecheck } from '../../components/HarnessLoginCard'
import { Markdown } from '../../components/Markdown'
import { TerminalView } from '../../components/TerminalView'
import { Chip, Empty, IconButton, Spinner } from '../../components/ui'
import { invoke, onUiEvent, run, useApi } from '../../lib/api'
import { useStore } from '../../lib/store'
import { useProjectData } from './ProjectData'
import { cx, STATUS_CHIP } from '../../lib/format'
import { toast } from '../../lib/toast'
import { ActivityCard } from '../../components/ActivityCard'
import { ModelEffortPicker } from '../../components/phase2/ModelEffortPicker'

type Item = { type: 'msg'; m: Message } | { type: 'tools'; list: Message[] }

function group(messages: Message[]): Item[] {
  const out: Item[] = []
  for (const m of messages) {
    if (m.kind === 'tool_use' || m.kind === 'tool_result') {
      const last = out[out.length - 1]
      if (last && last.type === 'tools') last.list.push(m)
      else out.push({ type: 'tools', list: [m] })
    } else out.push({ type: 'msg', m })
  }
  return out
}

function ToolGroup({ list }: { list: Message[] }) {
  const [open, setOpen] = useState(false)
  const uses = list.filter((m) => m.kind === 'tool_use')
  const names = [...new Set(uses.map((m) => (typeof m.meta.name === 'string' ? m.meta.name : m.content.split(/[\s(]/)[0])))].slice(0, 3)
  return (
    <div className="flex flex-col gap-1">
      <button onClick={() => setOpen((v) => !v)} className="flex items-center gap-1.5 self-start rounded-md px-1.5 py-0.5 text-xs text-muted hover:bg-[#F3F1EC] hover:text-ink">
        <Wrench size={12} />
        {uses.length || list.length} {uses.length === 1 ? 'Werkzeug-Aufruf' : 'Werkzeug-Aufrufe'}
        {names.length > 0 && <span className="text-faint">· {names.join(', ')}</span>}
        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
      </button>
      {open && (
        <div className="flex flex-col gap-1 rounded-[10px] border border-[#F0EEEA] bg-[#FCFBF9] p-2">
          {list.map((m) => (
            <pre key={m.id} className={cx('selectable m-0 max-h-[160px] overflow-auto font-mono text-[11.5px] leading-[1.5] whitespace-pre-wrap', m.kind === 'tool_result' ? 'text-muted' : 'text-[#33322F]')}>
              {m.kind === 'tool_use' ? '› ' : '  '}
              {m.content.length > 1200 ? m.content.slice(0, 1200) + ' …' : m.content}
            </pre>
          ))}
        </div>
      )}
    </div>
  )
}

function Checklist({ items, running = true }: { items: { id: string; text: string; state: string }[]; running?: boolean }) {
  if (items.length === 0) return null
  return (
    <div className="flex flex-col gap-[9px] rounded-xl bg-[#F5F4F0] px-4 py-3.5">
      {items.map((c) => (
        <div key={c.id} className={cx('flex items-center gap-2.5 text-[14px]', c.state === 'todo' ? 'text-muted' : 'text-ink')}>
          {c.state === 'done' ? (
            <span className="flex h-4 w-4 flex-none items-center justify-center rounded-full bg-ink">
              <Check size={10} strokeWidth={3.4} color="#fff" />
            </span>
          ) : c.state === 'doing' ? (
            <span
              title={running ? 'In Arbeit' : 'Angefangen, Lauf ruht'}
              className={cx('box-border h-4 w-4 flex-none rounded-full border-2 border-accent border-r-[#ECEAE5]', running && 'animate-spin-slow')}
            />
          ) : (
            <span className="box-border h-4 w-4 flex-none rounded-full border-[1.5px] border-dashed border-[#B5B2AA]" />
          )}
          {c.text}
        </div>
      ))}
    </div>
  )
}

function ReminderMenu({ onPick, onClose, hasReminder }: { onPick: (iso: string | null) => void; onClose: () => void; hasReminder: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const h = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && onClose()
    setTimeout(() => window.addEventListener('mousedown', h), 0)
    return () => window.removeEventListener('mousedown', h)
  }, [onClose])
  const at = (hours: number) => new Date(Date.now() + hours * 3600_000).toISOString()
  const tomorrow9 = () => {
    const d = new Date()
    d.setDate(d.getDate() + 1)
    d.setHours(9, 0, 0, 0)
    return d.toISOString()
  }
  const opts: [string, () => string | null][] = [
    ['In 1 Stunde', () => at(1)],
    ['In 3 Stunden', () => at(3)],
    ['Morgen um 9 Uhr', tomorrow9],
    ['In einer Woche', () => at(24 * 7)]
  ]
  return (
    <div ref={ref} className="absolute top-9 right-0 z-20 flex w-[200px] flex-col rounded-xl border border-line bg-white p-1 shadow-[0_6px_18px_rgba(0,0,0,0.08)] animate-pop-in">
      {opts.map(([label, fn]) => (
        <button key={label} className="rounded-lg px-2.5 py-1.5 text-left text-[13px] hover:bg-[#F3F1EC]" onClick={() => onPick(fn())}>
          {label}
        </button>
      ))}
      {hasReminder && (
        <button className="rounded-lg px-2.5 py-1.5 text-left text-[13px] text-[#A33A31] hover:bg-[#FDF6F5]" onClick={() => onPick(null)}>
          Erinnerung entfernen
        </button>
      )}
    </div>
  )
}

function HarnessSwitcher({
  current,
  list,
  pending,
  onPick
}: {
  current: HarnessId
  list: HarnessInfo[] | undefined
  pending: { harness: HarnessId; mode: 'once' | 'rule' } | null
  onPick: (h: HarnessId, mode: 'once' | 'rule' | null) => void
}) {
  const [ask, setAsk] = useState<HarnessId | null>(null)
  const [login, setLogin] = useState<HarnessId | null>(null)
  const loginHints = useLoginHints()
  const loginHint = login ? (loginHints.data ?? []).find((x) => x.harness === login) : undefined
  useLoginRecheck(loginHint ? [loginHint.harness] : [])
  // Angemeldet erkannt: Karte schließen und gleich nach dem Merken fragen
  useEffect(() => {
    if (login && loginHints.data && !loginHint && list?.find((x) => x.id === login)?.status === 'connected') {
      setAsk(login)
      setLogin(null)
    }
  }, [login, loginHint, loginHints.data, list])
  const items = list ?? (Object.keys(HARNESS_LABELS) as HarnessId[]).map((id) => ({ id, label: HARNESS_LABELS[id], status: 'connected', detail: null }) as unknown as HarnessInfo)
  const selected = pending?.harness ?? current
  return (
    <div className="relative flex items-center gap-1.5">
      {items.map((h) => {
        const ok = h.status === 'connected'
        const reason = h.status === 'not_installed' ? 'Nicht installiert' : h.status === 'not_logged_in' ? 'Nicht angemeldet' : h.status === 'error' ? (h.detail ?? 'Fehler') : ''
        return (
          <button
            key={h.id}
            disabled={!ok && h.status !== 'not_logged_in' && h.id !== current}
            title={ok ? h.label : `${h.label}: ${reason}`}
            onClick={() => {
              if (h.id === current) onPick(current, null)
              else if (h.status === 'not_logged_in') {
                setAsk(null)
                setLogin(h.id)
              } else setAsk(h.id)
            }}
            className={cx(
              'h-[26px] rounded-[7px] border px-2 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40',
              h.id === selected ? 'border-ink bg-white text-ink' : 'border-transparent text-muted hover:bg-[#F3F1EC] hover:text-ink'
            )}
          >
            {h.label.replace(' CLI', '')}
          </button>
        )
      })}
      {loginHint && (
        <div className="absolute right-0 bottom-9 z-20 flex w-[360px] flex-col gap-2 rounded-xl border border-line bg-white p-2 shadow-[0_6px_18px_rgba(0,0,0,0.06)] animate-pop-in">
          <HarnessLoginCard hint={loginHint} compact className="border-0" />
          <button className="self-end px-1 text-xs text-muted hover:text-ink" onClick={() => setLogin(null)}>
            Schließen
          </button>
        </div>
      )}
      {ask && (
        <div className="absolute right-0 bottom-9 z-20 flex w-[320px] flex-col gap-2 rounded-xl border border-line bg-white p-3 shadow-[0_6px_18px_rgba(0,0,0,0.06)] animate-pop-in">
          <span className="text-[13px] text-muted">
            Du stellst auf <b className="font-medium text-ink">{HARNESS_LABELS[ask]}</b> um. Wie soll ich das merken?
          </span>
          <button
            className="flex items-center gap-2 rounded-lg bg-[#F3F1EC] px-2.5 py-2 text-left text-[13px] font-medium hover:bg-[#ECEAE5]"
            onClick={() => {
              onPick(ask, 'once')
              setAsk(null)
            }}
          >
            Nur diesmal<span className="ml-auto font-normal text-muted">zählt als Signal</span>
          </button>
          <button
            className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] font-medium hover:bg-[#F3F1EC]"
            onClick={() => {
              onPick(ask, 'rule')
              setAsk(null)
            }}
          >
            Als Regel merken<span className="ml-auto font-normal text-muted">für diese Aufgabenart</span>
          </button>
          <button className="self-end text-xs text-muted hover:text-ink" onClick={() => setAsk(null)}>
            Abbrechen
          </button>
        </div>
      )}
    </div>
  )
}

export function ThreadView({ threadId }: { threadId: string }) {
  const s = useStore()
  const detail = useApi('threads.get', [threadId], (e) => (e.type === 'thread.updated' || e.type === 'checklist.updated' || e.type === 'decision.updated' || e.type === 'message.created') && 'threadId' in e && e.threadId === threadId)
  const harness = useApi('harness.list', [], (e) => e.type === 'harness.updated')
  const [tab, setTab] = useState<'log' | 'terminal'>('log')
  const [live, setLive] = useState<Record<string, string>>({})
  const [remind, setRemind] = useState(false)
  const [pendingSwitch, setPendingSwitch] = useState<{ harness: HarnessId; mode: 'once' | 'rule' } | null>(null)
  const [pendingModel, setPendingModel] = useState<{ model: string | null; effort: string | null } | null>(null)
  const sessions = useApi('threads.sessions', [threadId], (e) => e.type === 'thread.updated' && e.threadId === threadId)
  const scroller = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setTab('log')
    setPendingSwitch(null)
    setPendingModel(null)
    setLive({})
    invoke('threads.markRead', threadId).catch(() => {})
  }, [threadId])

  useEffect(
    () =>
      onUiEvent((e) => {
        if (e.type === 'message.delta' && e.threadId === threadId)
          setLive((p) => {
            return { ...p, [e.messageId]: (p[e.messageId] ?? '') + e.text }
          })
        if (e.type === 'message.created' && e.threadId === threadId) {
          const streamId = typeof e.message.meta.streamId === 'string' ? e.message.meta.streamId : e.message.id
          setLive((p) => {
            if (!(streamId in p)) return p
            const n = { ...p }
            delete n[streamId]
            return n
          })
        }
      }),
    [threadId]
  )

  const d = detail.data
  const items = useMemo(() => group(d?.messages ?? []), [d?.messages])
  useEffect(() => {
    const el = scroller.current
    if (el) el.scrollTop = el.scrollHeight
  }, [items.length, live, tab])

  if (detail.error && !d)
    return (
      <div className="flex flex-col">
        <div className="flex items-center gap-2 border-b border-[#F0EEEA] px-3.5 py-2.5">
          <IconButton label="Zurück zu den Threads" className="h-6 w-6" onClick={s.closeThread}>
            <ChevronLeft size={16} />
          </IconButton>
          <span className="text-[14px] font-medium">Thread</span>
        </div>
        <div className="p-4">
          <Empty title={detail.missing ? 'Thread-Ansicht ist noch nicht verfügbar' : 'Thread konnte nicht geladen werden'}>{detail.error}</Empty>
        </div>
      </div>
    )
  const { project } = useProjectData()
  if (!d)
    return (
      <div className="flex flex-1 items-center justify-center">
        <Spinner />
      </div>
    )

  const t = d.thread
  const chip = STATUS_CHIP[t.status]
  const usedDecisionIds = new Set(d.messages.filter((m) => m.kind === 'decision_card').map((m) => m.meta.decisionId as string))
  const firstCardFor = new Map<string, string>()
  for (const m of d.messages) if (m.kind === 'decision_card' && typeof m.meta.decisionId === 'string' && !firstCardFor.has(m.meta.decisionId)) firstCardFor.set(m.meta.decisionId, m.id)
  const looseDecisions = d.decisions.filter((x) => !usedDecisionIds.has(x.id) && x.status === 'open')
  const firstUserIdx = items.findIndex((i) => i.type === 'msg' && i.m.role === 'user')
  const isRunning = t.status === 'running' || t.status === 'queued'
  const lockedBy = project.lockedByDevice
  const canResume = !lockedBy && (t.status === 'stopped' || t.status === 'failed')
  const hl = HARNESS_LABELS[t.harness] ?? t.harness
  const info = harness.data?.find((h) => h.id === (pendingSwitch?.harness ?? t.harness))

  const send = async (text: string) => {
    const opts = pendingSwitch ? { harness: pendingSwitch.harness, switchMode: pendingSwitch.mode } : undefined
    const ok = await run('threads.send', threadId, text, opts)
    if (ok) {
      if (pendingSwitch?.mode === 'rule') toast.success(`Als Regel gemerkt: ${HARNESS_LABELS[pendingSwitch.harness]}`)
      setPendingSwitch(null)
      setPendingModel(null)
      detail.reload()
    }
    return ok
  }

  const renderMsg = (m: Message, idx: number) => {
    // Live-Text nur, solange die Nachricht in der DB noch als „streaming“ gilt; danach zählt der fertige Text
    // (Thread-Nachrichten werden per updateMessage abgeschlossen, ohne neues message.created).
    const streaming = m.meta.streaming === true && live[m.id] !== undefined && t.status === 'running'
    const content = streaming ? live[m.id] : m.content || (live[m.id] ?? '')
    if (m.kind === 'decision_card') {
      const dec = d.decisions.find((x) => x.id === m.meta.decisionId)
      if (!dec || firstCardFor.get(dec.id) !== m.id) return null
      return <DecisionCard key={m.id} decision={dec} onAnswered={detail.reload} />
    }
    if (m.role === 'user')
      return (
        <div key={m.id} className="flex flex-col items-end gap-1">
          <div className="selectable max-w-[400px] rounded-[18px] bg-userbubble px-4 py-[11px] text-[15px] leading-[1.55] whitespace-pre-wrap">{content}</div>
          {idx === firstUserIdx && (m.meta.forwarded || m.meta.source === 'chat') ? <span className="text-xs text-faint">Aus dem Projektchat weitergeleitet</span> : null}
        </div>
      )
    if (m.kind === 'activity') return <ActivityCard key={m.id} message={m} />
    if (m.kind === 'status')
      return (
        <div key={m.id} className="flex items-center gap-1.5 text-[13px] text-muted">
          <Info size={13} /> {content}
        </div>
      )
    if (m.kind === 'error')
      return (
        <div key={m.id} className="selectable rounded-xl border border-[#F1D2CD] bg-[#FDF6F5] px-3 py-2.5 text-[13px] text-[#A33A31]">
          {content}
        </div>
      )
    return <Markdown key={m.id} text={content} className={streaming ? 'caret' : undefined} />
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col animate-slide-in">
      <div className="flex items-center gap-2 border-b border-[#F0EEEA] px-3.5 py-2.5">
        <IconButton label="Zurück zu den Threads" className="-ml-1 h-6 w-6" onClick={s.closeThread}>
          <ChevronLeft size={16} />
        </IconButton>
        <h2 className="m-0 min-w-0 truncate text-[14px] font-medium">{t.title}</h2>
        <Chip bg={chip.bg} fg={chip.fg}>
          {THREAD_STATUS_LABELS[t.status]}
        </Chip>
        <div className="relative ml-auto flex items-center gap-0.5">
          {isRunning && (
            <IconButton label="Stoppen" className="h-7 w-7" onClick={() => void run('threads.stop', threadId)}>
              <Square size={13} />
            </IconButton>
          )}
          {canResume && (
            <IconButton label="Fortsetzen" className="h-7 w-7" onClick={() => void run('threads.resume', threadId)}>
              <Play size={14} />
            </IconButton>
          )}
          <IconButton label={t.reminderAt ? `Erinnerung: ${new Date(t.reminderAt).toLocaleString('de-DE')}` : 'Erinnerung setzen'} className={cx('h-7 w-7', t.reminderAt && 'text-[#3559B8]')} onClick={() => setRemind((v) => !v)}>
            <Bell size={14} />
          </IconButton>
          {t.status !== 'done' && (
            <IconButton label="Als erledigt markieren" className="h-7 w-7" onClick={() => void run('threads.setStatus', threadId, 'done').then((ok) => ok && toast.success('Als erledigt markiert'))}>
              <Check size={15} />
            </IconButton>
          )}
          {remind && (
            <ReminderMenu
              hasReminder={!!t.reminderAt}
              onClose={() => setRemind(false)}
              onPick={(iso) => {
                setRemind(false)
                void run('threads.setReminder', threadId, iso).then((ok) => ok && toast.success(iso ? 'Erinnerung gesetzt' : 'Erinnerung entfernt'))
              }}
            />
          )}
        </div>
      </div>
      <div className="flex items-center gap-1.5 border-b border-[#F0EEEA] bg-sidebar px-3.5 py-[7px] text-xs text-[#4A4945]">
        <Info size={13} className="flex-none text-muted" />
        <span className="min-w-0 truncate" title={d.routing?.reason}>
          {d.routing?.reason ?? `${hl} gewählt`}
          {d.routing?.fallbackUsed ? ' · Ausweich genutzt' : ''}
        </span>
        <button className="ml-auto flex-none text-muted underline hover:text-ink" onClick={() => s.go('harness')}>
          Regel ansehen
        </button>
      </div>
      {(t.branch || t.worktreePath) && (
        <div className="flex items-center gap-2 border-b border-[#F0EEEA] px-3.5 py-1.5 text-xs text-muted">
          <GitBranch size={12} className="flex-none" />
          {t.branch && <span className="font-mono text-[11.5px] text-[#33322F]">{t.branch}</span>}
          {t.worktreePath && (
            <span className="min-w-0 truncate font-mono text-[11.5px]" title={t.worktreePath}>
              {t.worktreePath.replace(/^\/Users\/[^/]+/, '~')}
            </span>
          )}
        </div>
      )}
      <div className="flex gap-4 border-b border-[#F0EEEA] px-4">
        {(['log', 'terminal'] as const).map((k) => (
          <button key={k} onClick={() => setTab(k)} className={cx('-mb-px border-b-2 py-2 text-[13px]', tab === k ? 'border-ink font-medium text-ink' : 'border-transparent text-muted hover:text-ink')}>
            {k === 'log' ? 'Verlauf' : 'Terminal'}
          </button>
        ))}
      </div>

      {tab === 'terminal' ? (
        <TerminalView threadId={threadId} />
      ) : (
        <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto">
          <div className="flex flex-col gap-4 px-[22px] py-[18px]">
            {items.length === 0 && d.checklist.length === 0 && <div className="text-[13px] text-muted">Noch kein Verlauf. Der Thread startet gleich.</div>}
            {items.map((it, i) => (
              <div key={it.type === 'msg' ? it.m.id : 'tools-' + it.list[0].id} className="flex flex-col gap-4">
                {it.type === 'tools' ? <ToolGroup list={it.list} /> : renderMsg(it.m, i)}
                {i === Math.max(0, firstUserIdx) && <Checklist items={d.checklist} running={t.status === 'running'} />}
              </div>
            ))}
            {items.length === 0 && <Checklist items={d.checklist} running={t.status === 'running'} />}
            {looseDecisions.map((x) => (
              <DecisionCard key={x.id} decision={x} onAnswered={detail.reload} />
            ))}
            {Object.keys(live)
              .filter((id) => t.status === 'running' && !d.messages.some((m) => m.id === id))
              .map((id) => (
                <Markdown key={id} text={live[id]} className="caret" />
              ))}
            {t.status === 'needs_you' && (
              <div className="flex items-center gap-2 text-[13px] text-muted">
                <span className="h-1.5 w-1.5 rounded-full bg-accent" />
                {hl} wartet auf dich
              </div>
            )}
            {t.status === 'running' && Object.keys(live).length === 0 && (
              <div className="flex items-center gap-2 text-[13px] text-muted">
                <Spinner /> {hl} arbeitet{t.stepText ? `: ${t.stepText}` : ' …'}
              </div>
            )}
          </div>
        </div>
      )}

      <div className="flex flex-col gap-1.5 px-3.5 pt-2.5 pb-3">
        <Composer size="sm" placeholder={lockedBy ? `Läuft gerade auf ${lockedBy}` : 'Im Thread antworten'} disabled={!!lockedBy} onSend={send} busy={t.status === 'running'} onStop={() => void run('threads.stop', threadId)} />
        <div className="flex items-center justify-end gap-1.5 text-xs text-muted">
          {pendingSwitch && (
            <span className="mr-auto rounded-md bg-[#FFFBF0] px-2 py-0.5 text-[#7A5B12]">
              Nächste Nachricht: {HARNESS_LABELS[pendingSwitch.harness]} · {pendingSwitch.mode === 'rule' ? 'als Regel' : 'nur diesmal'} ·{' '}
              {sessions.data?.some((x) => x.harness === pendingSwitch.harness) ? 'setzt frühere Sitzung fort' : 'mit Übergabe'}
            </span>
          )}
          <HarnessSwitcher
            current={t.harness}
            list={harness.data}
            pending={pendingSwitch}
            onPick={(h, mode) => {
              setPendingModel(null)
              setPendingSwitch(mode ? { harness: h, mode } : null)
            }}
          />
          <ModelEffortPicker thread={t} harness={pendingSwitch?.harness ?? t.harness} info={info} pending={pendingModel} onPending={setPendingModel} onSaved={detail.reload} />
        </div>
      </div>
    </div>
  )
}
