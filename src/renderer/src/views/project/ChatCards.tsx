// Karten im Projekt-Chat: Thread-Status, Routing, Entscheidungen, Artefakte.
import { useState } from 'react'
import { AlertTriangle, Info, Wrench } from 'lucide-react'
import type { Artifact, Message, RoutingRule, RoutingSuggestion } from '@shared/types'
import { HARNESS_LABELS, TASK_KIND_LABELS } from '@shared/types'
import { DecisionCard } from '../../components/DecisionCard'
import { MessageShell } from '../../components/MessageActions'
import { Markdown } from '../../components/Markdown'
import { RuleDialog } from '../../components/RuleDialog'
import { ArtifactPreview } from '../../components/ArtifactPreview'
import { HarnessBadge, HarnessTile, Pill, ProgressRing, StatusIcon } from '../../components/ui'
import { act, run } from '../../lib/api'
import { useStore } from '../../lib/store'
import { KIND_TINT } from '../../lib/artifacts'
import { toast } from '../../lib/toast'
import { useProjectData } from './ProjectData'
import { ThreadSummaryCard } from './ThreadSummaryCard'

const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

function ThreadLabel({ title, done, onOpen }: { title: string; done?: boolean; onOpen?: () => void }) {
  return (
    <button
      type="button"
      disabled={!onOpen}
      onClick={onOpen}
      title={onOpen ? 'Thread öffnen' : undefined}
      className="flex w-fit items-center gap-1.5 rounded text-xs text-faint enabled:hover:text-ink"
    >
      <svg width="14" height="10" viewBox="0 0 14 10" fill="none" stroke="#C9C7C1" strokeWidth="1.4" aria-hidden>
        <path d="M1 10V6a5 5 0 0 1 5-5h8" />
      </svg>
      {title}
      {done && (
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#8A8985" strokeWidth="2" aria-hidden>
          <circle cx="12" cy="12" r="9" />
          <path d="M8 12l3 3 5-6" />
        </svg>
      )}
    </button>
  )
}

export function ChatMessage({ m, streaming, onEdit, onRetry }: { m: Message; streaming?: boolean; onEdit?: (text: string) => void; onRetry?: () => void }) {
  const { threads, decisions, project } = useProjectData()
  const store = useStore()
  const decisionThreadId = m.kind === 'decision_card' ? decisions.find((d) => d.id === str(m.meta.decisionId))?.threadId : undefined
  const threadTitle =
    str(m.meta.threadTitle) ?? (m.role === 'thread' || m.kind === 'decision_card' ? threads.find((t) => t.id === (str(m.meta.threadId) ?? decisionThreadId))?.title : undefined)
  const thread = threads.find((t) => t.id === (str(m.meta.threadId) ?? decisionThreadId ?? m.threadId))

  if (m.role === 'user' && m.kind === 'text') {
    return (
      <MessageShell id={m.id} text={m.content} align="end" reactions onEdit={onEdit ? () => onEdit(m.content) : undefined}>
        <div className="selectable max-w-[520px] rounded-[18px] bg-userbubble px-4 py-[11px] text-[15px] leading-[1.55] whitespace-pre-wrap animate-pop-in">{m.content}</div>
      </MessageShell>
    )
  }

  let body: React.ReactNode
  switch (m.kind) {
    case 'thread_card':
      body = <ThreadCard m={m} />
      break
    case 'routing_card':
      body = m.meta.variant === 'suggestion' || str(m.meta.suggestionId) ? <SuggestionCard m={m} /> : <RuleCard m={m} weakened={m.meta.variant === 'weakened'} />
      break
    case 'decision_card':
      body = <DecisionFromMessage m={m} />
      break
    case 'artifact':
      body = <ArtifactTiles m={m} />
      break
    case 'status':
      body = (
        <div className="flex items-center gap-1.5 text-[13px] text-muted">
          <Info size={13} className="flex-none" /> {m.content}
        </div>
      )
      break
    case 'error':
      body = (
        <div className="flex items-start gap-2 rounded-xl border border-[#F1D2CD] bg-[#FDF6F5] px-3 py-2.5 text-[13px] text-[#A33A31]">
          <AlertTriangle size={15} className="mt-px flex-none" /> <span className="selectable">{m.content}</span>
        </div>
      )
      break
    case 'tool_use':
    case 'tool_result':
      body = (
        <div className="flex items-center gap-1.5 text-xs text-muted">
          <Wrench size={12} /> <span className="truncate">{str(m.meta.name) ?? m.content.split('\n')[0]}</span>
        </div>
      )
      break
    default:
      body = <Markdown text={m.content} className={streaming ? 'caret' : undefined} />
  }
  // Fertig-Meldung eines Threads (Review bereit) als Zusammenfassungskarte
  if (m.role === 'thread' && m.kind === 'text' && m.threadId === null && str(m.meta.threadId) && m.meta.status === 'review') body = <ThreadSummaryCard m={m} />
  if (m.content === '' && m.kind === 'text' && streaming) body = <span className="caret text-[15px] text-faint" />
  const inner = (
    <div className="flex flex-col gap-2.5 animate-fade-in">
      {threadTitle && <ThreadLabel title={threadTitle} done={thread?.status === 'done' || thread?.status === 'review'} onOpen={thread ? () => store.openThread(project.id, thread.id, thread.title) : undefined} />}
      {body}
    </div>
  )
  if (m.kind === 'text' && !streaming && m.content)
    return (
      <MessageShell id={m.id} text={m.content} align="start" onRetry={onRetry}>
        {inner}
      </MessageShell>
    )
  return inner
}

function ThreadCard({ m }: { m: Message }) {
  const { threads, project } = useProjectData()
  const s = useStore()
  const tid = str(m.meta.threadId)
  const t = threads.find((x) => x.id === tid)
  const title = t?.title ?? str(m.meta.title) ?? m.content
  const step = num(m.meta.step)
  const total = num(m.meta.total)
  const progress = step && total ? step / total : t?.status === 'done' || t?.status === 'review' ? 1 : t?.status === 'queued' ? 0.04 : 0.25
  const stepText = t?.stepText ?? str(m.meta.stepText)
  const sub = stepText ? (step && total ? `Schritt ${step} von ${total}: ${stepText}` : stepText) : t ? undefined : 'Thread wird vorbereitet'
  return (
    <>
      {m.content && t && m.content !== title && <Markdown text={m.content} />}
      <button
        disabled={!tid}
        onClick={() => tid && s.openThread(project.id, tid, title)}
        className="flex max-w-[560px] items-center gap-2.5 rounded-xl border border-line bg-[#FCFBF9] px-3 py-2.5 text-left transition-colors hover:border-[#DEDBD4] hover:bg-[#F9F8F5]"
      >
        {t && (t.status === 'needs_you' || t.status === 'failed' || t.status === 'stopped') ? <StatusIcon status={t.status} /> : <ProgressRing value={progress} spin={t?.status === 'running' && !(step && total)} />}
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-[14px] font-medium">{title}</span>
          {sub && <span className="truncate text-xs text-muted">{sub}</span>}
        </span>
        {(t?.harness || str(m.meta.harness)) && (
          <span title={str(m.meta.reason)}>
            <HarnessBadge harness={(t?.harness ?? str(m.meta.harness)) as string} />
          </span>
        )}
        {t?.unread && <span className="flex-none rounded-md bg-[#FBE3E1] px-[7px] py-0.5 text-[11px] font-semibold text-[#A33A31]">Neue Nachrichten</span>}
      </button>
    </>
  )
}

function ruleText(r: Pick<RoutingRule, 'taskKind' | 'harness' | 'fallback' | 'label'>): string {
  const kind = r.label ?? TASK_KIND_LABELS[r.taskKind] ?? r.taskKind
  const fb = r.fallback.length ? ', dann ' + r.fallback.map((h) => HARNESS_LABELS[h] ?? h).join(', ') : ''
  return `${kind} → ${HARNESS_LABELS[r.harness] ?? r.harness}${fb}`
}

function RuleCard({ m, weakened }: { m: Message; weakened?: boolean }) {
  const { rules, reloadRouting, project } = useProjectData()
  const ruleId = str(m.meta.ruleId)
  const rule = rules.find((r) => r.id === ruleId)
  const [editing, setEditing] = useState(false)
  const [undone, setUndone] = useState(false)
  const metaRule = m.meta.rule as RoutingRule | undefined

  const r = rule ?? metaRule
  return (
    <>
      {m.content && <Markdown text={m.content} />}
      <div className={weakened ? 'flex max-w-[560px] flex-col gap-2.5 rounded-xl border border-[#E6D3A8] bg-[#FFFBF0] p-3.5' : 'flex max-w-[560px] flex-col gap-2.5 rounded-xl border border-line bg-[#FCFBF9] p-3.5'}>
        <div className="flex items-center gap-2.5">
          <HarnessTile harness={r?.harness ?? 'claude-code'} />
          <div className="flex min-w-0 flex-col gap-0.5">
            <b className="text-[14px] font-medium">{undone ? 'Routing zurückgenommen' : weakened ? 'Regel oft überstimmt – stimmt sie noch?' : 'Routing gemerkt'}</b>
            <span className="text-[13px] text-muted">{r ? ruleText(r) : 'Regel nicht mehr vorhanden'}</span>
          </div>
          {r && (r.source === 'detected' ? <span className="ml-auto"><Pill bg="#E5ECFB" fg="#3559B8">Erkannt</Pill></span> : <span className="ml-auto"><Pill bg="#F8E6DF" fg="#9A4A2E">Von dir</Pill></span>)}
        </div>
        {r && !undone && (
          <>
            <div className="flex flex-wrap gap-2 text-[13px] text-[#4A4945]">
              <span className="rounded-md bg-[#F3F1EC] px-2 py-[3px]">Gilt für: {r.projectId ? 'dieses Projekt' : 'alle Projekte'}</span>
              <span className="rounded-md bg-[#F3F1EC] px-2 py-[3px]">Gespeichert in Memory › Routing</span>
            </div>
            <div className="flex gap-2">
              <button
                className="h-[30px] rounded-lg border border-[#DEDBD4] bg-white px-3 text-[13px] font-medium hover:bg-[#F7F6F3]"
                onClick={async () => {
                  if (!rule) return
                  if (await run('routing.deleteRule', rule.id)) {
                    setUndone(true)
                    reloadRouting()
                  }
                }}
              >
                {weakened ? 'Regel löschen' : 'Rückgängig'}
              </button>
              {rule?.projectId && (
                <button
                  className="h-[30px] rounded-lg border border-[#DEDBD4] bg-white px-3 text-[13px] font-medium hover:bg-[#F7F6F3]"
                  onClick={async () => {
                    const res = await act('routing.saveRule', { ...rule, projectId: null })
                    if (res) {
                      toast.success('Gilt jetzt für alle Projekte')
                      reloadRouting()
                    }
                  }}
                >
                  Für alle Projekte
                </button>
              )}
              <button className="h-[30px] rounded-lg px-3 text-[13px] font-medium text-muted hover:bg-[#F3F1EC] hover:text-ink" disabled={!rule} onClick={() => setEditing(true)}>
                Ändern
              </button>
            </div>
          </>
        )}
      </div>
      {editing && rule && <RuleDialog rule={rule} defaultProjectId={project.id} onClose={() => setEditing(false)} onSaved={reloadRouting} />}
    </>
  )
}

function SuggestionCard({ m }: { m: Message }) {
  const { suggestions, reloadRouting } = useProjectData()
  const sid = str(m.meta.suggestionId)
  const sug = suggestions.find((x) => x.id === sid) ?? (m.meta.suggestion as RoutingSuggestion | undefined)
  const [state, setState] = useState<'open' | 'accepted' | 'rejected'>(sug?.status === 'accepted' ? 'accepted' : sug?.status === 'rejected' ? 'rejected' : 'open')
  const accept = async () => {
    if (!sid) return
    const r = await act('routing.acceptSuggestion', sid)
    if (r) {
      setState('accepted')
      reloadRouting()
    }
  }
  const reject = async () => {
    if (!sid) return
    if (await run('routing.rejectSuggestion', sid)) {
      setState('rejected')
      reloadRouting()
    }
  }
  return (
    <>
      {m.content && <Markdown text={m.content} />}
      <div className="flex max-w-[560px] flex-col gap-3 rounded-xl border border-[#E6D3A8] bg-[#FFFBF0] p-3.5">
        <div className="flex items-center gap-2.5">
          <b className="text-[14px] font-medium">{state === 'accepted' ? 'Als Regel gespeichert' : state === 'rejected' ? 'Nicht gespeichert' : 'Als Regel speichern?'}</b>
          <span className="ml-auto">
            <Pill bg="#F6EBCF" fg="#7A5B12">
              Vorschlag
            </Pill>
          </span>
        </div>
        {sug && <span className="text-[14px]">{ruleText(sug.rule)}</span>}
        {sug?.evidence && (
          <div className="flex flex-col gap-1 text-[13px] text-muted">
            {sug.evidence
              .split('\n')
              .filter(Boolean)
              .map((l, i) => (
                <span key={i}>· {l.replace(/^[-·*]\s*/, '')}</span>
              ))}
          </div>
        )}
        {state === 'open' && (
          <div className="flex gap-2">
            <button className="h-[30px] rounded-lg bg-ink px-3 text-[13px] font-medium text-white hover:bg-black" onClick={accept}>
              Ja, speichern
            </button>
            <button className="h-[30px] rounded-lg px-3 text-[13px] font-medium text-muted hover:bg-[#F6EBCF] hover:text-ink" onClick={reject}>
              Nein, nicht vorschlagen
            </button>
          </div>
        )}
      </div>
      {state === 'open' && <span className="text-xs text-muted">Ein Vorschlag wird nie still zur Regel. Erst dein Ja speichert ihn mit Herkunft „Erkannt“.</span>}
    </>
  )
}

function DecisionFromMessage({ m }: { m: Message }) {
  const { decisions, reloadDecisions } = useProjectData()
  const d = decisions.find((x) => x.id === str(m.meta.decisionId))
  return (
    <>
      {m.content && (!d || d.question !== m.content) && <Markdown text={m.content} />}
      {d ? (
        <div className="max-w-[560px]">
          <DecisionCard decision={d} onAnswered={reloadDecisions} />
        </div>
      ) : (
        <span className="text-[13px] text-muted">Entscheidung wird geladen …</span>
      )}
    </>
  )
}

function ArtifactTiles({ m }: { m: Message }) {
  const { artifacts } = useProjectData()
  const [open, setOpen] = useState<Artifact | null>(null)
  const ids = Array.isArray(m.meta.artifactIds) ? (m.meta.artifactIds as string[]) : [str(m.meta.artifactId)].filter(Boolean)
  const list = ids.map((id) => artifacts.find((a) => a.id === id)).filter((a): a is Artifact => !!a)
  return (
    <>
      {m.content && list.length > 0 && <Markdown text={m.content} />}
      <div className="flex flex-wrap gap-2.5">
        {list.length === 0 && (
          <div className="flex h-[112px] w-[112px] items-end overflow-hidden rounded-xl border border-line bg-[#F3F1EC]">
            <span className="w-full bg-gradient-to-b from-[rgba(30,29,27,0.35)] to-[rgba(30,29,27,0.92)] px-2 pt-[22px] pb-[7px] text-[11px] leading-[1.3] text-white">{m.content || 'Artefakt'}</span>
          </div>
        )}
        {list.map((a) => (
          <button key={a.id} onClick={() => setOpen(a)} className="relative h-[112px] w-[112px] overflow-hidden rounded-xl border border-line text-left transition-transform hover:-translate-y-px" style={{ background: KIND_TINT[a.kind].tint }}>
            {a.kind === 'markdown' ? (
              <span className="absolute top-2.5 right-2.5 left-2.5 font-serif text-xs leading-[1.15] text-ink">{a.title}</span>
            ) : (
              <span className="absolute top-3 right-2.5 left-2.5 h-[52px] rounded-[5px] bg-white shadow-[0_1px_3px_rgba(0,0,0,0.08)]" />
            )}
            <span className="absolute right-0 bottom-0 left-0 bg-gradient-to-b from-[rgba(30,29,27,0.35)] to-[rgba(30,29,27,0.92)] px-2 pt-[22px] pb-[7px] text-[11px] leading-[1.3] text-white">{a.title}</span>
          </button>
        ))}
      </div>
      {open && <ArtifactPreview artifact={open} onClose={() => setOpen(null)} />}
    </>
  )
}

