import { useEffect, useMemo, useRef, useState } from 'react'
import type { MessageTag } from '@shared/tags'
import { ChevronDown } from 'lucide-react'
import type { Message } from '@shared/types'
import { Composer, type ComposerHandle } from '../../components/Composer'
import { SelectionReply } from '../../components/SelectionReply'
import { CoordinatorFooter } from '../../components/composer/CoordinatorFooter'
import { Spinner } from '../../components/ui'
import { BrandMark } from '../../components/BrandMark'
import { VirtualList, type VirtualListHandle } from '../../components/VirtualList'
import { invoke, onUiEvent, run, useApi } from '../../lib/api'
import { reloadsProjectChat } from './chatReload'
import { useStickToBottom } from '../../lib/stickToBottom'
import { useStore } from '../../lib/store'
import { dayLabel } from '../../lib/format'
import { foldThreadNotes, latestThreadNotices } from '@shared/thread-result'
import { RunaBadge } from '../../components/runa/RunaFigure'
import { useRuna } from '../../components/runa/runaState'
import { ChatMessage } from './ChatCards'
import { withoutCoveredNotices } from '@shared/thread-digest'
import { withoutRoutedThreadCards } from '@shared/thread-routing'
import { useProjectData } from './ProjectData'
import { t } from '@shared/i18n'

const SEEN_KEY = (pid: string) => `leitstand.seen.${pid}`

function NewDivider() {
  const wave = (
    <svg width="100%" height="6" viewBox="0 0 200 6" preserveAspectRatio="none" className="flex-1" aria-hidden>
      <path d="M0 3 Q5 0 10 3 T20 3 T30 3 T40 3 T50 3 T60 3 T70 3 T80 3 T90 3 T100 3 T110 3 T120 3 T130 3 T140 3 T150 3 T160 3 T170 3 T180 3 T190 3 T200 3" fill="none" stroke="#E7A398" strokeWidth="1" />
    </svg>
  )
  return (
    <div className="flex items-center gap-2.5 text-xs text-[#C9543F]">
      {wave}{t('New')}{wave}
    </div>
  )
}

export function ChatPane() {
  const s = useStore()
  const { project, busy } = useProjectData()
  const pid = project.id
  // chat.changed: sync applied messages or recorded fetched attachments (comes without message.created)
  const chat = useApi('chat.list', [pid], (e) => reloadsProjectChat(pid, e))
  // Live text per message (message.delta) and freshly arrived messages, until the list is reloaded
  const [live, setLive] = useState<Record<string, string>>({})
  const [pending, setPending] = useState<Message[]>([])
  const [seenAt] = useState(() => localStorage.getItem(SEEN_KEY(pid)))
  const scroller = useRef<HTMLDivElement>(null)
  const composer = useRef<ComposerHandle>(null)
  const { stick, showJump, scrollProps, jumpToEnd } = useStickToBottom(scroller, pid)
  const list = useRef<VirtualListHandle>(null)
  // Edit: text and pills of the message back into the input field (one-time, then free again)
  const [draft, setDraft] = useState<{ text: string; tags: MessageTag[] } | undefined>(undefined)
  // Reply: quote before the typed text (one-time, then free again)
  const [quote, setQuote] = useState<string | undefined>(undefined)
  useEffect(() => {
    if (quote === undefined) return
    const t = setTimeout(() => setQuote(undefined), 0)
    return () => clearTimeout(t)
  }, [quote])
  useEffect(() => {
    if (draft === undefined) return
    const t = setTimeout(() => setDraft(undefined), 0)
    return () => clearTimeout(t)
  }, [draft])

  useEffect(() => {
    setLive({})
    setPending([])
  }, [pid])

  useEffect(
    () =>
      onUiEvent((e) => {
        if (e.type === 'message.delta' && e.projectId === pid && e.threadId === null) {
          setLive((prev) => {
            // text is only the new chunk – append
            return { ...prev, [e.messageId]: (prev[e.messageId] ?? '') + e.text }
          })
        }
        if (e.type === 'message.deleted' && e.projectId === pid && e.threadId === null) setPending((p) => p.filter((m) => m.id !== e.messageId))
        if (e.type === 'message.created' && e.projectId === pid && e.threadId === null) {
          // Replace a known message (e.g. updated artifact card) instead of appending it twice
          setPending((p) => (p.some((m) => m.id === e.message.id) ? p.map((m) => (m.id === e.message.id ? e.message : m)) : [...p, e.message]))
          // the finished message replaces the provisional stream bubble (meta.streamId)
          const streamId = typeof e.message.meta.streamId === 'string' ? e.message.meta.streamId : e.message.id
          setLive((prev) => {
            if (!(streamId in prev)) return prev
            const next = { ...prev }
            delete next[streamId]
            return next
          })
        }
      }),
    [pid]
  )

  const allMessages = useMemo(() => {
    const base = chat.data ?? []
    const ids = new Set(base.map((m) => m.id))
    const merged = [...base, ...pending.filter((m) => !ids.has(m.id))]
    // Streaming messages that don't exist yet
    for (const id of Object.keys(live)) {
      if (!merged.some((m) => m.id === id))
        merged.push({ id, projectId: pid, threadId: null, role: 'coordinator', kind: 'text', content: '', meta: {}, createdAt: new Date().toISOString() })
    }
    // No duplicate thread card: if the thread is already shown below the user message, that row is enough
    return withoutRoutedThreadCards(merged)
  }, [chat.data, pending, live, pid])

  // Notices that a grouped update contains are hidden – but they still count as the latest one, so no older one asks again
  const { messages, notes } = useMemo(() => {
    const folded = foldThreadNotes(allMessages)
    return { messages: withoutCoveredNotices(folded.messages), notes: folded.notes }
  }, [allMessages])
  const latestNotices = useMemo(() => latestThreadNotices(allMessages), [allMessages])

  // remember as read
  useEffect(() => {
    const last = messages[messages.length - 1]
    if (last) localStorage.setItem(SEEN_KEY(pid), last.createdAt)
  }, [messages, pid])

  useEffect(() => {
    const el = scroller.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [messages, live])

  const firstNewIdx = seenAt ? messages.findIndex((m) => m.createdAt > seenAt && m.role !== 'user') : -1

  const send = async (text: string) => {
    stick.current = true
    const ok = await run('chat.send', pid, text)
    if (ok) chat.reload()
    return ok
  }

  const locked = !!project.lockedByDevice
  const runaBusy = useRuna().data?.busy.includes(pid) ?? false
  const chips: { label: string; onClick: () => void }[] = [
    // Suggestions only appear in an empty project chat: there is no "recent work" there yet, but a folder to explore
    { label: t('Get to know the project'), onClick: () => void send(t('Look at the working folder: what is it about, how is it structured, what is open? Then suggest the next steps.')) },
    { label: t('Create a plan'), onClick: () => void send(t('Create a plan for this project: goal, milestones and first threads.')) },
    { label: t('Connect subscriptions and harnesses'), onClick: () => s.openSettings('harness') }
  ]

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={scroller}
        className="min-h-0 flex-1 overflow-y-auto"
        {...scrollProps}
      >
        <div className="mx-auto flex w-full max-w-[min(65rem,calc(50%+424px))] flex-col gap-[22px] px-11 pt-[22px] pb-6">
          {chat.loading && !chat.data && !chat.missing && (
            <div className="flex justify-center py-10">
              <Spinner />
            </div>
          )}
          {(chat.data || chat.missing) && messages.length === 0 && (
            <div className="flex flex-col gap-3 animate-fade-in">
              <BrandMark size={26} className="text-ink" />
              <div className="read-[15px] leading-[1.6]">{t('Hi, I’m looking forward to getting started with {project}. Here are a few ways to begin.', { project: project.name })}</div>
              <div className="flex flex-wrap gap-2">
                {chips.map((c) => (
                  <button key={c.label} disabled={locked} onClick={c.onClick} className="rounded-full border border-[#E8E6E1] px-3 py-[7px] text-[13px] text-[#33322F] transition-colors hover:border-[#D6D3CC] hover:bg-hover disabled:opacity-50">
                    {c.label}
                  </button>
                ))}
              </div>
              {chat.missing && <div className="text-xs text-faint">{t('The coordinator isn’t connected yet – messages will be delivered later.')}</div>}
            </div>
          )}
          {messages.length > 0 && (
            <VirtualList
              key={pid}
              ref={list}
              items={messages}
              scrollRef={scroller}
              stickRef={stick}
              gap={22}
              estimate={110}
              itemKey={(m) => m.id}
              render={(m, i) => {
                const prev = messages[i - 1]
                const showDay = !prev || new Date(m.createdAt).getTime() - new Date(prev.createdAt).getTime() > 3 * 3600_000
                return (
                  <div className="flex flex-col gap-[22px]">
                    {showDay && <div className="text-center text-xs text-faint">{dayLabel(m.createdAt)}</div>}
                    {i === firstNewIdx && i > 0 && <NewDivider />}
                    <ChatMessage
                      m={live[m.id] !== undefined ? { ...m, content: live[m.id] } : m}
                      streaming={live[m.id] !== undefined}
                      locked={locked}
                      notes={notes.get(m.id)}
                      latestNotice={latestNotices.has(m.id) || (Array.isArray(m.meta.covers) && m.meta.covers.some((id) => latestNotices.has(id as string)))}
                      onReply={locked ? undefined : setQuote}
                      onRetry={
                        locked || m.role !== 'coordinator'
                          ? undefined
                          : () => {
                              const prevUser = [...messages.slice(0, i)].reverse().find((x) => x.role === 'user' && x.kind === 'text')
                              if (prevUser) void send(prevUser.content)
                            }
                      }
                    />
                  </div>
                )
              }}
            />
          )}
          {runaBusy && (
            <div className="flex items-center gap-2 text-[13px] text-muted animate-fade-in">
              <RunaBadge size={44} mood="think" className="animate-pulse motion-reduce:animate-none" /> {t('Runa is having a look …')}
            </div>
          )}
          {busy && Object.keys(live).length === 0 && (
            <div className="flex items-center gap-2 text-[13px] text-muted animate-fade-in">
              <BrandMark size={18} className="animate-pulse text-ink" /> {t('Coordinator is thinking …')}
            </div>
          )}
        </div>
      </div>
      {!locked && <SelectionReply key={pid} scrollRef={scroller} composer={composer} onSend={send} />}
      {showJump && (
        <button
          aria-label={t('Jump to end')}
          className="absolute bottom-[130px] left-1/2 flex h-8 w-8 -translate-x-1/2 items-center justify-center rounded-full border border-line bg-surface shadow-[0_2px_8px_rgba(0,0,0,0.08)] hover:bg-hover"
          onClick={() => {
            list.current?.scrollToEnd()
            jumpToEnd()
          }}
        >
          <ChevronDown size={16} />
        </button>
      )}
      <div className="mx-auto flex w-full max-w-[min(65rem,calc(50%+424px))] flex-col gap-1.5 px-11 pb-[18px]">
        <Composer
          handle={composer}
          placeholder={locked ? t('Currently running on {device}', { device: project.lockedByDevice }) : t('Ask the coordinator or call Runa in with @Runa …')}
          onSend={send}
          busy={busy}
          onStop={() => void run('chat.stop', pid)}
          onFocus={() => void invoke('chat.prewarm', pid).catch(() => {})}
          disabled={locked}
          autoFocus
          initial={draft?.text}
          quote={quote}
          initialTags={draft?.tags}
          projectId={pid}
          mentions
          connectorPick={{ kind: 'coordinator', projectId: pid }}
          footer={<CoordinatorFooter project={project} disabled={locked} />}
        />
      </div>
    </div>
  )
}

