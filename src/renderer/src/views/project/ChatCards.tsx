// Cards in the project chat: thread status, routing, decisions, artifacts.
import { splitAttachments } from '@shared/attachments'
import { withSyncedFiles } from '@shared/synced-files'
import { splitTags, type MessageTag } from '@shared/tags'
import { calmNotice, displayTitle, hideInternalIds } from '@shared/notice-text'
import { routedLabel, routedThreadsOf } from '@shared/thread-routing'
import { MessageFiles } from '../../components/sync/Transfers'
import { MessageTags } from '../../components/composer/Tags'
import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, CornerDownRight, Info, MessageCircle, Trash2, Wrench } from 'lucide-react'
import type { Message, RoutingRule, RoutingSuggestion } from '@shared/types'
import { HARNESS_LABELS, TASK_KIND_LABELS } from '@shared/types'
import { DecisionCard } from '../../components/DecisionCard'
import { UserText } from '../../components/UserText'
import { continueInNewThread, MessageShell, quoteFor } from '../../components/MessageActions'
import { Markdown } from '../../components/Markdown'
import { RuleDialog } from '../../components/RuleDialog'
import { HarnessBadge, HarnessTile, Pill, ProgressRing, StatusIcon } from '../../components/ui'
import { act, invoke, run } from '../../lib/api'
import { useStore } from '../../lib/store'
import { toast } from '../../lib/toast'
import { useProjectData } from './ProjectData'
import { detailsOf, isThreadNote, wholeText } from '@shared/thread-result'
import { FoldedText, TechnicalDetails, ThreadNote } from './FoldedText'
import { ApplyQuestion, ThreadResult } from './ThreadResult'
import { ArtifactCard } from './ArtifactCard'
import { ResultFilesBlock } from '../../components/ResultFiles'
import type { ResultFilesMeta } from '@shared/result-files'
import { threadRefsOf } from '@shared/thread-links'
import { RunaMessage } from '../../components/runa/RunaMessage'
import { runaMeta } from '@shared/api/runa'
import { t, tn } from '@shared/i18n'
import { toolLabel } from '@shared/tool-labels'

const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

function ThreadLabel({ title, done, onOpen, className = '', arc = true }: { title: string; done?: boolean; onOpen?: () => void; className?: string; arc?: boolean }) {
  return (
    <button
      type="button"
      disabled={!onOpen}
      onClick={onOpen}
      title={onOpen ? t('Open thread') : undefined}
      className={`flex w-fit items-start gap-1.5 rounded read-[12px] leading-[1.35] text-faint enabled:hover:text-ink ${className}`}
    >
      {/* Arc from the text edge of the message below up to the title: shows that the message belongs to this thread */}
      {arc && (
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="#C9C7C1" strokeWidth="1.4" className="mt-[7px] flex-none" aria-hidden>
          <path d="M1 14V6a5 5 0 0 1 5-5h8" />
        </svg>
      )}
      {/* Speech bubble like in Claude: shows that this is about a thread */}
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
  latestNotice = false,
  notes,
  onEdit,
  onRetry,
  onReply
}: {
  m: Message
  streaming?: boolean
  locked?: boolean
  /** Latest completion message of its thread (only it asks about merging). */
  latestNotice?: boolean
  /** What the thread wrote to the coordinator before this result, folded away below it. */
  notes?: Message[]
  onEdit?: (text: string, tags: MessageTag[]) => void
  onRetry?: () => void
  /** Reply: quote into the input field. */
  onReply?: (quote: string) => void
}) {
  const { threads, decisions, project } = useProjectData()
  const store = useStore()
  const decisionThreadId = m.kind === 'decision_card' ? decisions.find((d) => d.id === str(m.meta.decisionId))?.threadId : undefined
  const rawThreadTitle =
    str(m.meta.threadTitle) ?? (m.role === 'thread' || m.kind === 'decision_card' ? threads.find((t) => t.id === (str(m.meta.threadId) ?? decisionThreadId))?.title : undefined)
  const threadTitle = rawThreadTitle === undefined ? undefined : displayTitle(rawThreadTitle)
  const thread = threads.find((t) => t.id === (str(m.meta.threadId) ?? decisionThreadId ?? m.threadId))

  // Thread titles in coordinator text become links: the ones it was written with first, then all current titles
  const titleKey = m.role === 'coordinator' && m.kind === 'text' && !streaming ? threads.map((x) => `${x.id}\u0000${displayTitle(x.title)}`).join('\u0001') : ''
  const threadRefs = useMemo(
    () => (titleKey ? [...threadRefsOf(m.meta), ...titleKey.split('\u0001').map((x) => ({ id: x.split('\u0000')[0], title: x.split('\u0000')[1] }))] : undefined),
    [titleKey, m.meta]
  )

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
        {parts.text.trim() && <div className="selectable max-w-[520px] rounded-[18px] bg-userbubble px-4 py-[11px] read-[15px] leading-[1.55] break-words whitespace-pre-wrap animate-pop-in"><UserText text={parts.text} mentions={m.threadId === null} /></div>}
        <RoutedThreads m={m} />
      </MessageShell>
    )
  }

  // Completion/error message of a thread in the project chat
  const notice = m.role === 'thread' && m.kind === 'text' && m.threadId === null && !!str(m.meta.threadId)
  const runa = m.role === 'coordinator' && m.kind === 'text' ? runaMeta(m.meta) : null
  // A coordinator message in place of the thread's notice: the thread's own words and its notes share one folded line
  const covers = m.role === 'coordinator' && Array.isArray(m.meta.covers)
  const technical = [covers ? detailsOf(m) : null, ...(notes ?? []).map((n) => (m.meta.digest === true ? `**${displayTitle(str(n.meta.threadTitle) ?? 'Thread')}**\n\n${wholeText(n)}` : wholeText(n)))].filter((x): x is string => !!x)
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
      // One card per created/changed artifact; batch messages (several) as rows that wrap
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
    case 'result_files': {
      const meta = m.meta as unknown as ResultFilesMeta
      body = <ResultFilesBlock files={meta.files ?? []} root={meta.root ?? null} device={meta.device} note={m.content || undefined} attached={meta.attached} />
      break
    }
    case 'status':
      body = (
        <div className="flex items-center gap-1.5 read-[13px] text-muted">
          <Info size={13} className="flex-none" /> {m.content}
        </div>
      )
      break
    case 'error':
      body = (
        <div className="flex items-start gap-2 rounded-xl border border-[#F1D2CD] bg-[#FDF6F5] px-3 py-2.5 read-[13px] text-[#A33A31]">
          <AlertTriangle size={15} className="mt-px flex-none" /> <span className="selectable">{m.content}</span>
        </div>
      )
      break
    case 'tool_use':
    case 'tool_result':
      body = (
        <div className="flex items-center gap-1.5 read-[12px] leading-[1.35] text-muted">
          <Wrench size={12} /> <span className="truncate">{str(m.meta.name) ? toolLabel(str(m.meta.name)!, m.meta.input) : m.content.split('\n')[0]}</span>
        </div>
      )
      break
    default:
      // Completion/error notes of older runs had the title in bold mid-sentence – display it plainly
      body = runa ? <RunaMessage m={m} meta={runa} locked={locked} /> : isThreadNote(m) ? <ThreadNote m={m} /> : !streaming && !covers && detailsOf(m) ? <FoldedText text={notice ? calmNotice(m.content) : m.content} details={detailsOf(m)} threads={threadRefs} /> : <Markdown text={notice ? calmNotice(m.content) : m.role === 'coordinator' ? hideInternalIds(m.content) : m.content} className={streaming ? 'caret' : undefined} linkTitles={m.role !== 'user' && !streaming} threads={threadRefs} />
  }
  // Completion message of a thread (review ready): short summary and question as normal text
  if (m.role === 'thread' && m.kind === 'text' && m.threadId === null && str(m.meta.threadId) && (m.meta.status === 'review' || m.meta.status === 'done')) body = <ThreadResult m={m} latest={latestNotice} />
  if (m.content === '' && m.kind === 'text' && streaming) body = <span className="caret read-[15px] text-faint" />
  const inner = (
    <div className="flex flex-col gap-2.5 animate-fade-in">
      {threadTitle && <ThreadLabel className="-mb-1.5" title={threadTitle} done={thread?.status === 'done' || thread?.status === 'review'} onOpen={thread ? () => store.openThread(project.id, thread.id, thread.title) : undefined} />}
      {/* Like in Claude: the reference sits as a header above the message, the arc leads into the text below */}
      {m.role === 'coordinator' && Array.isArray(m.meta.threadIds) && <AutoThreadLinks m={m} />}
      {body}
      {/* Takes the place of the thread's own notice, so it also asks in its place */}
      {m.role === 'coordinator' && m.meta.digest !== true && Array.isArray(m.meta.covers) && Array.isArray(m.meta.threadIds) && (
        <ApplyQuestion threadId={str(m.meta.threadIds[0]) ?? ''} at={m.createdAt} latest={latestNotice} />
      )}
      {technical.length > 0 && <TechnicalDetails texts={technical} />}
    </div>
  )
  if (m.kind === 'text' && !streaming && m.content)
    return (
      <MessageShell
        m={m}
        text={wholeText(m)}
        align="start"
        markdown
        locked={locked}
        onRetry={runa ? undefined : onRetry}
        onReply={onReply ? () => onReply(quoteFor(m.content)) : undefined}
        onContinue={async () => {
          const t = await continueInNewThread(project.id, wholeText(m))
          if (t) store.openThread(project.id, t.id, t.title)
        }}
      >
        {inner}
      </MessageShell>
    )
  return inner
}

/** Below a user message: where the coordinator routed it (meta.routedThreads), one click per row to the thread. */
export function RoutedThreads({ m }: { m: Message }) {
  const { threads, project } = useProjectData()
  const s = useStore()
  const list = routedThreadsOf(m.meta)
  if (!list.length) return null
  const open = (threadId: string, title: string) => {
    const th = threads.find((x) => x.id === threadId)
    if (th) return s.openThread(project.id, threadId, th.title)
    // Thread may be in another project (moved) – open it there
    void invoke('threads.get', threadId)
      .then((d) => s.openThread(d.thread.projectId, threadId, d.thread.title))
      .catch(() => toast.info(t('“{title}” no longer exists.', { title })))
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
            title={t('Open thread')}
            className="flex max-w-[520px] items-center gap-1 rounded read-[12px] leading-[1.35] text-faint transition-colors hover:text-ink"
          >
            <CornerDownRight size={12} className="flex-none" />
            <span className="truncate">{routedLabel({ action: r.action, title })}</span>
          </button>
        )
      })}
    </div>
  )
}

/** The coordinator's own feedback (thread done, question, error): references to the affected threads */
function AutoThreadLinks({ m }: { m: Message }) {
  const { threads, project } = useProjectData()
  const store = useStore()
  const ids = (m.meta.threadIds as unknown[]).filter((x): x is string => typeof x === 'string')
  const titles = Array.isArray(m.meta.threadTitles) ? (m.meta.threadTitles as unknown[]) : []
  if (!ids.length) return null
  // Grouped update: the threads are linked in the text, the head line only says how many
  if (m.meta.digest === true) return <ThreadLabel className="-mb-1.5" title={tn(ids.length, '{count} thread', '{count} threads')} />
  return (
    <div className="-mb-1.5 flex flex-wrap gap-x-3 gap-y-0.5">
      {ids.map((id, i) => {
        const t = threads.find((x) => x.id === id)
        const title = displayTitle(t?.title ?? (typeof titles[i] === 'string' ? (titles[i] as string) : 'Thread'))
        // Only the first reference carries the arc, otherwise further arcs point into the middle of the text
        return <ThreadLabel key={id} arc={i === 0} title={title} done={t?.status === 'done' || t?.status === 'review'} onOpen={t ? () => store.openThread(project.id, t.id, t.title) : undefined} />
      })}
    </div>
  )
}

function ThreadCard({ m }: { m: Message }) {
  const { threads, project } = useProjectData()
  const s = useStore()
  const tid = str(m.meta.threadId)
  const th = threads.find((x) => x.id === tid)
  const missing = !!tid && !th
  // Not in the list: just being created, in another project (moved) or deleted
  const [gone, setGone] = useState(false)
  useEffect(() => {
    if (!missing) return setGone(false)
    let current = true
    invoke('threads.get', tid!).then(
      () => undefined,
      () => current && setGone(true)
    )
    return () => {
      current = false
    }
  }, [missing, tid])
  const title = displayTitle(th?.title ?? str(m.meta.title) ?? m.content)
  const step = num(m.meta.step)
  const total = num(m.meta.total)
  const progress = step && total ? step / total : th?.status === 'done' || th?.status === 'review' ? 1 : th?.status === 'queued' ? 0.04 : 0.25
  const stepText = th?.stepText ?? str(m.meta.stepText)
  const sub = stepText ? (step && total ? t('Step {step} of {total}: {text}', { step, total, text: stepText }) : stepText) : th ? undefined : t('Preparing thread')
  const state = gone ? t('No longer available') : sub
  return (
    <>
      {m.content && th && displayTitle(m.content) !== title && <Markdown text={m.content} />}
      <button
        disabled={!tid || gone}
        onClick={() => {
          if (!tid) return
          if (th) return s.openThread(project.id, tid, title)
          // Thread may be in another project (moved) – open it there
          void invoke('threads.get', tid)
            .then((d) => s.openThread(d.thread.projectId, tid, d.thread.title))
            .catch(() => toast.info(t('This thread no longer exists.')))
        }}
        className="flex max-w-[560px] items-center gap-2.5 rounded-xl border border-line bg-[#FCFBF9] px-3 py-2.5 text-left transition-colors enabled:hover:border-[#DEDBD4] enabled:hover:bg-hover"
      >
        {gone ? <Trash2 size={16} className="flex-none text-faint" /> : th && (th.status === 'needs_you' || th.status === 'failed' || th.status === 'stopped') ? <StatusIcon status={th.status} /> : <ProgressRing value={progress} spin={th?.status === 'running' && !(step && total)} />}
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate read-[14px] font-medium">{title}</span>
          {state && <span className="truncate read-[12px] leading-[1.35] text-muted">{state}</span>}
        </span>
        {(th?.harness || str(m.meta.harness)) && (
          <span title={str(m.meta.reason)}>
            <HarnessBadge harness={(th?.harness ?? str(m.meta.harness)) as string} />
          </span>
        )}
        {th?.unread && <span className="flex-none rounded-md bg-[#FBE3E1] px-[7px] py-0.5 read-[11px] font-semibold text-[#A33A31]">{t('New messages')}</span>}
      </button>
    </>
  )
}

function ruleText(r: Pick<RoutingRule, 'taskKind' | 'harness' | 'fallback' | 'label'> & { model?: string | null; effort?: string | null }): string {
  const kind = r.label ?? (TASK_KIND_LABELS[r.taskKind] ? t(TASK_KIND_LABELS[r.taskKind]) : r.taskKind)
  const fb = r.fallback.length ? `, ${t('then {list}', { list: r.fallback.map((h) => HARNESS_LABELS[h] ?? h).join(', ') })}` : ''
  const how = [r.model, r.effort ? t('Effort {effort}', { effort: r.effort }) : ''].filter(Boolean).join(' · ')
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
            <b className="read-[14px] font-medium">{undone ? t('Routing undone') : weakened ? t('Rule often overridden – is it still right?') : t('Routing remembered')}</b>
            <span className="read-[13px] text-muted">{r ? ruleText(r) : t('Rule no longer exists')}</span>
          </div>
          {r && (r.source === 'detected' ? <span className="ml-auto"><Pill bg="var(--c-accent-soft)" fg="var(--c-link)">{t('Detected')}</Pill></span> : <span className="ml-auto"><Pill bg="var(--c-raised2)" fg="var(--c-text2)">{t('By you')}</Pill></span>)}
        </div>
        {r && !undone && (
          <>
            <div className="flex flex-wrap gap-2 read-[13px] text-[#4A4945]">
              <span className="rounded-md bg-[#F3F1EC] px-2 py-[3px]">{r.projectId ? t('Applies to: this project') : t('Applies to: all projects')}</span>
              <span className="rounded-md bg-[#F3F1EC] px-2 py-[3px]">{t('Saved in Memory › Routing')}</span>
            </div>
            <div className="flex gap-2">
              <button
                className="h-[30px] rounded-lg border border-[#DEDBD4] bg-white px-3 read-[13px] font-medium hover:bg-hover"
                onClick={async () => {
                  if (!rule) return
                  if (await run('routing.deleteRule', rule.id)) {
                    setUndone(true)
                    reloadRouting()
                  }
                }}
              >
                {weakened ? t('Delete rule') : t('Undo')}
              </button>
              {rule?.projectId && (
                <button
                  className="h-[30px] rounded-lg border border-[#DEDBD4] bg-white px-3 read-[13px] font-medium hover:bg-hover"
                  onClick={async () => {
                    const res = await act('routing.saveRule', { ...rule, projectId: null })
                    if (res) {
                      toast.success(t('Now applies to all projects'))
                      reloadRouting()
                    }
                  }}
                >
                  {t('For all projects')}
                </button>
              )}
              <button className="h-[30px] rounded-lg px-3 read-[13px] font-medium text-muted hover:bg-hover hover:text-ink" disabled={!rule} onClick={() => setEditing(true)}>
                {t('Edit', undefined, 'change')}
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
  // The list only contains open suggestions: if this one is missing, it has already been decided (also elsewhere, e.g. in the rules)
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
      {/* The card shows the rule and evidence itself – don't repeat the same text above it */}
      {m.content && !sug && !decided && <Markdown text={m.content} />}
      <div className="flex max-w-[560px] flex-col gap-3 rounded-xl border border-[#E6D3A8] bg-[#FFFBF0] p-3.5">
        <div className="flex items-center gap-2.5">
          <b className="read-[14px] font-medium">
            {state === 'accepted' ? t('Saved as a rule') : state === 'rejected' ? t('Not saved') : decided ? t('Suggestion decided') : t('Save as a rule?')}
          </b>
          <span className="ml-auto">
            <Pill bg="var(--c-warn-bg2)" fg="var(--c-warn)">
              {t('Suggestion')}
            </Pill>
          </span>
        </div>
        {sug && <span className="read-[14px]">{ruleText(sug.rule)}</span>}
        {sug?.evidence && (
          <div className="flex flex-col gap-1 read-[13px] text-muted">
            {sug.evidence
              .split('\n')
              .filter(Boolean)
              .map((l, i) => (
                <span key={i}>· {l.replace(/^[-·*]\s*/, '')}</span>
              ))}
          </div>
        )}
        {decided && <span className="read-[13px] text-muted">{m.content}</span>}
        {state === 'open' && !decided && (
          <div className="flex gap-2">
            <button className="h-[30px] rounded-lg bg-ink px-3 read-[13px] font-medium text-white hover:bg-black" onClick={accept}>
              {t('Yes, save')}
            </button>
            <button className="h-[30px] rounded-lg px-3 read-[13px] font-medium text-muted hover:bg-[#F6EBCF] hover:text-ink" onClick={reject}>
              {t('No, don’t suggest')}
            </button>
          </div>
        )}
      </div>
      {state === 'open' && !decided && <span className="read-[12px] leading-[1.35] text-muted">{t('A suggestion never silently becomes a rule. Only your yes saves it, with origin “Detected”.')}</span>}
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
        <span className="read-[13px] text-muted">{t('Loading decision …')}</span>
      )}
    </>
  )
}


