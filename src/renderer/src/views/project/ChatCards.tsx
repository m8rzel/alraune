// Karten im Projekt-Chat: Thread-Status, Routing, Entscheidungen, Artefakte.
import { splitAttachments } from '@shared/attachments'
import { withSyncedFiles } from '@shared/synced-files'
import { splitTags, type MessageTag } from '@shared/tags'
import { calmNotice, displayTitle, hideInternalIds } from '@shared/notice-text'
import { routedLabel, routedThreadsOf } from '@shared/thread-routing'
import { MessageFiles } from '../../components/sync/Transfers'
import { MessageTags } from '../../components/composer/Tags'
import { useState } from 'react'
import { AlertTriangle, CornerDownRight, Info, MessageCircle, Wrench } from 'lucide-react'
import type { Message, RoutingRule, RoutingSuggestion } from '@shared/types'
import { HARNESS_LABELS, TASK_KIND_LABELS } from '@shared/types'
import { DecisionCard } from '../../components/DecisionCard'
import { continueInNewThread, MessageShell, quoteFor } from '../../components/MessageActions'
import { Markdown } from '../../components/Markdown'
import { RuleDialog } from '../../components/RuleDialog'
import { HarnessBadge, HarnessTile, Pill, ProgressRing, StatusIcon } from '../../components/ui'
import { act, invoke, run } from '../../lib/api'
import { useStore } from '../../lib/store'
import { toast } from '../../lib/toast'
import { useProjectData } from './ProjectData'
import { ThreadSummaryCard } from './ThreadSummaryCard'
import { ArtifactCard } from './ArtifactCard'

const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

function ThreadLabel({ title, done, onOpen, className = '', arc = true }: { title: string; done?: boolean; onOpen?: () => void; className?: string; arc?: boolean }) {
  return (
    <button
      type="button"
      disabled={!onOpen}
      onClick={onOpen}
      title={onOpen ? 'Thread öffnen' : undefined}
      className={`flex w-fit items-start gap-1.5 rounded text-xs text-faint enabled:hover:text-ink ${className}`}
    >
      {/* Bogen von der Textkante der Nachricht darunter hoch zum Titel: zeigt, dass die Nachricht zu diesem Thread gehört */}
      {arc && (
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="#C9C7C1" strokeWidth="1.4" className="mt-[7px] flex-none" aria-hidden>
          <path d="M1 14V6a5 5 0 0 1 5-5h8" />
        </svg>
      )}
      {/* Sprechblase wie bei Claude: zeigt, dass es um einen Thread geht */}
      <MessageCircle size={12} className="mt-0.5 flex-none" aria-hidden />
      {title}
      {done && (
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#8A8985" strokeWidth="2" className="mt-0.5 flex-none" aria-hidden>
          <circle cx="12" cy="12" r="9" />
          <path d="M8 12l3 3 5-6" />
        </svg>
      )}
    </button>
  )
}

export function ChatMessage({
  m,
  streaming,
  locked = false,
  onEdit,
  onRetry,
  onReply
}: {
  m: Message
  streaming?: boolean
  locked?: boolean
  onEdit?: (text: string, tags: MessageTag[]) => void
  onRetry?: () => void
  /** Antworten: Zitat ins Eingabefeld. */
  onReply?: (quote: string) => void
}) {
  const { threads, decisions, project } = useProjectData()
  const store = useStore()
  const decisionThreadId = m.kind === 'decision_card' ? decisions.find((d) => d.id === str(m.meta.decisionId))?.threadId : undefined
  const rawThreadTitle =
    str(m.meta.threadTitle) ?? (m.role === 'thread' || m.kind === 'decision_card' ? threads.find((t) => t.id === (str(m.meta.threadId) ?? decisionThreadId))?.title : undefined)
  const threadTitle = rawThreadTitle === undefined ? undefined : displayTitle(rawThreadTitle)
  const thread = threads.find((t) => t.id === (str(m.meta.threadId) ?? decisionThreadId ?? m.threadId))

  if (m.role === 'user' && m.kind === 'text') {
    const withTags = splitAttachments(m.content)
    const tagged = splitTags(withTags.text)
    const parts = { text: tagged.text, attachments: withSyncedFiles(withTags.attachments, m.meta) }
    return (
      <MessageShell
        m={m}
        text={parts.text}
        align="end"
        locked={locked}
        onEdit={onEdit ? () => onEdit(parts.text, tagged.tags) : undefined}
        onReply={onReply ? () => onReply(quoteFor(parts.text)) : undefined}
      >
        <MessageTags list={tagged.tags} />
        <MessageFiles list={parts.attachments} meta={m.meta} messageId={m.id} projectId={m.projectId} />
        {parts.text.trim() && <div className="selectable max-w-[520px] rounded-[18px] bg-userbubble px-4 py-[11px] text-[15px] leading-[1.55] break-words whitespace-pre-wrap animate-pop-in">{parts.text}</div>}
        <RoutedThreads m={m} />
      </MessageShell>
    )
  }

  // Fertig-/Fehler-Meldung eines Threads im Projekt-Chat
  const notice = m.role === 'thread' && m.kind === 'text' && m.threadId === null && !!str(m.meta.threadId)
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
      // Eine Karte je angelegtem/geändertem Artefakt; Sammelmeldungen (mehrere) als Zeilen, die umbrechen
      body = Array.isArray(m.meta.artifactIds) ? (
        <div className="flex flex-wrap gap-2">
          {(m.meta.artifactIds as unknown[])
            .filter((x): x is string => typeof x === 'string')
            .map((id) => (
              <ArtifactCard key={id} m={{ ...m, content: '', meta: { ...m.meta, artifactId: id } }} />
            ))}
        </div>
      ) : (
        <ArtifactCard m={m} />
      )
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
      // Fertig-/Fehler-Hinweise älterer Läufe hatten den Titel fett mitten im Satz – ruhig anzeigen
      body = <Markdown text={notice ? calmNotice(m.content) : m.role === 'coordinator' ? hideInternalIds(m.content) : m.content} className={streaming ? 'caret' : undefined} linkTitles={m.role !== 'user' && !streaming} />
  }
  // Fertig-Meldung eines Threads (Review bereit) als Zusammenfassungskarte
  if (m.role === 'thread' && m.kind === 'text' && m.threadId === null && str(m.meta.threadId) && m.meta.status === 'review') body = <ThreadSummaryCard m={m} />
  if (m.content === '' && m.kind === 'text' && streaming) body = <span className="caret text-[15px] text-faint" />
  const inner = (
    <div className="flex flex-col gap-2.5 animate-fade-in">
      {threadTitle && <ThreadLabel className="-mb-1.5" title={threadTitle} done={thread?.status === 'done' || thread?.status === 'review'} onOpen={thread ? () => store.openThread(project.id, thread.id, thread.title) : undefined} />}
      {/* Wie bei Claude: der Verweis steht als Kopfzeile über der Nachricht, der Bogen führt in den Text darunter */}
      {m.role === 'coordinator' && Array.isArray(m.meta.threadIds) && <AutoThreadLinks m={m} />}
      {body}
    </div>
  )
  if (m.kind === 'text' && !streaming && m.content)
    return (
      <MessageShell
        m={m}
        text={m.content}
        align="start"
        markdown
        locked={locked}
        onRetry={onRetry}
        onReply={onReply ? () => onReply(quoteFor(m.content)) : undefined}
        onContinue={async () => {
          const t = await continueInNewThread(project.id, m.content)
          if (t) store.openThread(project.id, t.id, t.title)
        }}
      >
        {inner}
      </MessageShell>
    )
  return inner
}

/** Unter einer Nutzer-Nachricht: wohin der Koordinator sie gegeben hat (meta.routedThreads), je Zeile ein Klick zum Thread. */
export function RoutedThreads({ m }: { m: Message }) {
  const { threads, project } = useProjectData()
  const s = useStore()
  const list = routedThreadsOf(m.meta)
  if (!list.length) return null
  const open = (threadId: string, title: string) => {
    const t = threads.find((x) => x.id === threadId)
    if (t) return s.openThread(project.id, threadId, t.title)
    // Thread liegt evtl. in einem anderen Projekt (verschoben) – dort öffnen
    void invoke('threads.get', threadId)
      .then((d) => s.openThread(d.thread.projectId, threadId, d.thread.title))
      .catch(() => toast.info(`„${title}“ gibt es nicht mehr.`))
  }
  return (
    <div className="flex flex-col items-end gap-0.5" data-testid="routed-threads">
      {list.map((r) => {
        const title = threads.find((x) => x.id === r.threadId)?.title ?? r.title
        return (
          <button
            key={r.threadId}
            type="button"
            onClick={() => open(r.threadId, title)}
            title="Thread öffnen"
            className="flex max-w-[520px] items-center gap-1 rounded text-xs text-faint transition-colors hover:text-ink"
          >
            <CornerDownRight size={12} className="flex-none" />
            <span className="truncate">{routedLabel({ action: r.action, title })}</span>
          </button>
        )
      })}
    </div>
  )
}

/** Eigene Rückmeldung des Koordinators (Thread fertig, Frage, Fehler): Verweise auf die betroffenen Threads */
function AutoThreadLinks({ m }: { m: Message }) {
  const { threads, project } = useProjectData()
  const store = useStore()
  const ids = (m.meta.threadIds as unknown[]).filter((x): x is string => typeof x === 'string')
  const titles = Array.isArray(m.meta.threadTitles) ? (m.meta.threadTitles as unknown[]) : []
  if (!ids.length) return null
  return (
    <div className="-mb-1.5 flex flex-wrap gap-x-3 gap-y-0.5">
      {ids.map((id, i) => {
        const t = threads.find((x) => x.id === id)
        const title = displayTitle(t?.title ?? (typeof titles[i] === 'string' ? (titles[i] as string) : 'Thread'))
        // Nur der erste Verweis trägt den Bogen, sonst zeigen weitere Bögen mitten in den Text
        return <ThreadLabel key={id} arc={i === 0} title={title} done={t?.status === 'done' || t?.status === 'review'} onOpen={t ? () => store.openThread(project.id, t.id, t.title) : undefined} />
      })}
    </div>
  )
}

function ThreadCard({ m }: { m: Message }) {
  const { threads, project } = useProjectData()
  const s = useStore()
  const tid = str(m.meta.threadId)
  const t = threads.find((x) => x.id === tid)
  const title = displayTitle(t?.title ?? str(m.meta.title) ?? m.content)
  const step = num(m.meta.step)
  const total = num(m.meta.total)
  const progress = step && total ? step / total : t?.status === 'done' || t?.status === 'review' ? 1 : t?.status === 'queued' ? 0.04 : 0.25
  const stepText = t?.stepText ?? str(m.meta.stepText)
  const sub = stepText ? (step && total ? `Schritt ${step} von ${total}: ${stepText}` : stepText) : t ? undefined : 'Thread wird vorbereitet'
  return (
    <>
      {m.content && t && displayTitle(m.content) !== title && <Markdown text={m.content} />}
      <button
        disabled={!tid}
        onClick={() => {
          if (!tid) return
          if (t) return s.openThread(project.id, tid, title)
          // Thread liegt evtl. in einem anderen Projekt (verschoben) – dort öffnen
          void invoke('threads.get', tid)
            .then((d) => s.openThread(d.thread.projectId, tid, d.thread.title))
            .catch(() => toast.info('Diesen Thread gibt es nicht mehr.'))
        }}
        className="flex max-w-[560px] items-center gap-2.5 rounded-xl border border-line bg-[#FCFBF9] px-3 py-2.5 text-left transition-colors hover:border-[#DEDBD4] hover:bg-hover"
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

function ruleText(r: Pick<RoutingRule, 'taskKind' | 'harness' | 'fallback' | 'label'> & { model?: string | null; effort?: string | null }): string {
  const kind = r.label ?? TASK_KIND_LABELS[r.taskKind] ?? r.taskKind
  const fb = r.fallback.length ? ', dann ' + r.fallback.map((h) => HARNESS_LABELS[h] ?? h).join(', ') : ''
  const how = [r.model, r.effort ? `Aufwand ${r.effort}` : ''].filter(Boolean).join(' · ')
  return `${kind} → ${HARNESS_LABELS[r.harness] ?? r.harness}${how ? ` · ${how}` : ''}${fb}`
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
          {r && (r.source === 'detected' ? <span className="ml-auto"><Pill bg="var(--c-accent-soft)" fg="var(--c-link)">Erkannt</Pill></span> : <span className="ml-auto"><Pill bg="var(--c-raised2)" fg="var(--c-text2)">Von dir</Pill></span>)}
        </div>
        {r && !undone && (
          <>
            <div className="flex flex-wrap gap-2 text-[13px] text-[#4A4945]">
              <span className="rounded-md bg-[#F3F1EC] px-2 py-[3px]">Gilt für: {r.projectId ? 'dieses Projekt' : 'alle Projekte'}</span>
              <span className="rounded-md bg-[#F3F1EC] px-2 py-[3px]">Gespeichert in Memory › Routing</span>
            </div>
            <div className="flex gap-2">
              <button
                className="h-[30px] rounded-lg border border-[#DEDBD4] bg-white px-3 text-[13px] font-medium hover:bg-hover"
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
                  className="h-[30px] rounded-lg border border-[#DEDBD4] bg-white px-3 text-[13px] font-medium hover:bg-hover"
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
              <button className="h-[30px] rounded-lg px-3 text-[13px] font-medium text-muted hover:bg-hover hover:text-ink" disabled={!rule} onClick={() => setEditing(true)}>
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
  // Die Liste enthält nur offene Vorschläge: fehlt dieser, ist er schon entschieden (auch anderswo, z. B. in den Regeln)
  const decided = state === 'open' && !!sid && !sug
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
      {/* Die Karte zeigt Regel und Belege selbst – den gleichen Text nicht noch einmal darüber */}
      {m.content && !sug && !decided && <Markdown text={m.content} />}
      <div className="flex max-w-[560px] flex-col gap-3 rounded-xl border border-[#E6D3A8] bg-[#FFFBF0] p-3.5">
        <div className="flex items-center gap-2.5">
          <b className="text-[14px] font-medium">
            {state === 'accepted' ? 'Als Regel gespeichert' : state === 'rejected' ? 'Nicht gespeichert' : decided ? 'Vorschlag entschieden' : 'Als Regel speichern?'}
          </b>
          <span className="ml-auto">
            <Pill bg="var(--c-warn-bg2)" fg="var(--c-warn)">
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
        {decided && <span className="text-[13px] text-muted">{m.content}</span>}
        {state === 'open' && !decided && (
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
      {state === 'open' && !decided && <span className="text-xs text-muted">Ein Vorschlag wird nie still zur Regel. Erst dein Ja speichert ihn mit Herkunft „Erkannt“.</span>}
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


