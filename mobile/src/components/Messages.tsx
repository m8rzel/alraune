// Messages in the coordinator chat and in the thread, in the style of the Claude iOS app: user as a light accent-tinted bubble
// on the right, answers as running text without avatar and name row. Plus thread and artifact cards, decisions
// (with a custom answer) and one quiet line for the technical steps between two answers. Long press on a message opens the menu (MessageMenu):
// react, reply, copy, select, delete and edit your own; reactions show as pills below the message.
import { useRef, useState, type ComponentRef, type ReactNode } from 'react'
import { Pressable, TextInput, View } from 'react-native'
import * as Haptics from 'expo-haptics'
import { router } from 'expo-router'
import { ChevronDown, ChevronRight, CornerDownRight, File as FileIcon, MessageCircle, FileText, Image as ImageIcon } from 'lucide-react-native'
import type { Artifact, Decision, Message, RunaOverview, Thread } from '@/api/contract'
import { fileName, splitAttachments, type MessageAttachment } from '@/lib/attachments'
import { advice, decisionAsk, isWeighty, plainBlock, recommendedOption, shortQuestion } from '@/lib/decisionCard'
import { harnessMeta, plainText, quoteFor, threadDot } from '@/lib/format'
import { runaMeta, splitMentions } from '@/lib/runa'
import { groupSteps, stepCount, stepRows, type StepRow } from '@/lib/steps'
import { toolImageNote, toolLabel } from '@/lib/tool-labels'
import { useAction } from '@/lib/useAction'
import type { Transport } from '@/api/transport'
import { fonts, useTheme } from '@/theme'
import { ArtifactCard } from './ArtifactThumb'
import { MessageMenu, type MenuTarget } from './MessageMenu'
import { HOLD_DELAY, HoldContext } from './HoldScroll'
import { Markdown } from './Markdown'
import { attachedMedia, ChatMedia } from './ChatMedia'
import { plainTitle, routedLabel, routedThreadsOf, withoutRoutedThreadCards } from '@/lib/threadRouting'
import { RunaMessage } from './runa/RunaMessage'
import { Button, Dot, HarnessBadge, Radio, Txt } from './ui'
import { t, tn } from '@/i18n'

const ARTIFACT_KINDS: Artifact['kind'][] = ['html', 'markdown', 'image', 'file', 'link']

/** Line above an answered or cancelled decision, per kind (English source text for t()). */
const CLOSED_TEXT = {
  choice: { made: 'Decision made', cancelled: 'Decision cancelled' },
  permission: { made: 'Approval given', cancelled: 'Approval cancelled' },
  harness_switch: { made: 'Harness switch decided', cancelled: 'Harness switch cancelled' },
} as const

export function MessageList({
  messages,
  macId,
  threads,
  decisions,
  artifacts,
  transport,
  onDecided,
  onReply,
  locked,
  runa,
}: {
  messages: Message[]
  macId: string
  threads?: Thread[]
  decisions?: Decision[]
  /** Artifacts of the project, so cards show title and kind correctly. */
  artifacts?: Artifact[]
  transport?: Transport
  onDecided?: () => void
  /** Reply: the quote goes into the input field. */
  onReply?: (quote: string) => void
  /** Runs on another device: only copy and select, no reactions, no changes. */
  locked?: boolean
  /** Runa's state on this Mac, for the buttons below her messages; null = she cannot be steered from here. */
  runa?: RunaOverview | null
}) {
  const { c } = useTheme()
  const act = useAction()
  const [menu, setMenu] = useState<MenuTarget | null>(null)
  const writable = !!transport && !locked
  const react = (m: Message, emoji: string) => transport && void act(() => transport.call('messages.react', m.id, emoji))
  const hold = (m: Message, text: string) => (rect: { y: number; height: number }) => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {})
    setMenu({ message: m, text, own: m.role === 'user', ...rect })
  }
  // Internal links in agent text: artifact or thread inside the app, as on the Mac
  const openLink = (href: string) => {
    const art = /^leitstand:\/\/artifact\/([A-Za-z0-9_-]{1,80})(?:\?|$)/.exec(href)
    const th = /^leitstand:\/\/thread\/([A-Za-z0-9_-]{1,80})$/.exec(href)
    if (art) router.push({ pathname: '/artifact/[id]', params: { id: art[1], mac: macId, project: messages[0]?.projectId ?? '' } })
    else if (th) router.push({ pathname: '/thread/[id]', params: { id: th[1], mac: macId } })
  }
  const shownDecisions = new Set<string>()
  const out = groupSteps(withoutRoutedThreadCards(withoutCovered(messages)).filter(hasText)).map((item) => {
    if (Array.isArray(item)) return <StepsLine key={`steps-${item[0].id}`} list={item} />
    const m = item
    const meta = m.meta ?? {}
    const hers = runaMeta(meta)
    if (hers) return <RunaMessage key={m.id} m={m} meta={hers} runa={writable ? runa : null} transport={transport} macId={macId} onLink={openLink} />
    if (m.role === 'user') {
      // Split off the attachment block: text as a bubble, attachments as small tiles below it
      const { text, attachments } = splitAttachments(m.content)
      const shown = text.trim()
      return (
        <View key={m.id} style={{ alignSelf: 'flex-end', maxWidth: '84%', alignItems: 'flex-end', gap: 6 }}>
          {shown || !attachments.length ? (
            <Hold onHold={hold(m, shown || m.content)} label={shown || m.content}>
              <View style={{ backgroundColor: c.accentSoft, borderRadius: 22, paddingVertical: 10, paddingHorizontal: 16 }}>
                <Txt size={16} style={{ lineHeight: 23 }}>
                  {splitMentions(shown || m.content).map((part, i) =>
                    i % 2 ? (
                      <Txt key={i} size={16} weight="semibold" color={c.runaInk}>
                        {part}
                      </Txt>
                    ) : (
                      part
                    )
                  )}
                </Txt>
              </View>
            </Hold>
          ) : null}
          {attachments.length ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 6 }}>
              {attachments.map((a, i) => (
                <AttachmentTile key={`${m.id}:${i}`} attachment={a} />
              ))}
            </View>
          ) : null}
          <Reactions m={m} align="end" onToggle={writable ? (e) => react(m, e) : undefined} />
          <RoutedLines m={m} threads={threads} macId={macId} />
        </View>
      )
    }
    switch (m.kind) {
      case 'thread_card': {
        const th = threads?.find((x) => x.id === meta.threadId)
        return (
          <Pressable
            key={m.id}
            accessibilityRole="button"
            accessibilityLabel={t('Open thread {title}', { title: th?.title ?? m.content })}
            disabled={typeof meta.threadId !== 'string'}
            onPress={() => router.push({ pathname: '/thread/[id]', params: { id: String(meta.threadId), mac: macId } })}
            style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 14, borderRadius: 18, borderWidth: 1, borderColor: c.line, backgroundColor: pressed ? c.hover : c.pop })}
          >
            <HarnessBadge harness={th?.harness ?? 'claude-code'} size={28} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Txt size={15} weight="semibold" lines={1}>
                {th?.title ?? m.content}
              </Txt>
              <Txt size={13} color={c.muted} lines={1}>
                {th ? [harnessMeta(th.harness).label, th.stepText].filter(Boolean).join(' · ') : 'Thread'}
              </Txt>
            </View>
            {th ? <Dot kind={threadDot(th)} /> : <ChevronRight size={18} color={c.muted} strokeWidth={1.8} />}
          </Pressable>
        )
      }
      case 'decision_card': {
        const d = decisions?.find((x) => x.id === meta.decisionId)
        if (d) shownDecisions.add(d.id)
        return d && transport ? (
          <DecisionCard key={m.id} decision={d} transport={transport} threads={threads} onDecided={onDecided} />
        ) : (
          <Markdown key={m.id} text={m.content} onLink={openLink} />
        )
      }
      case 'artifact': {
        const a = artifacts?.find((x) => x.id === meta.artifactId)
        const metaKind = typeof meta.kind === 'string' && (ARTIFACT_KINDS as string[]).includes(meta.kind) ? (meta.kind as Artifact['kind']) : null
        return (
          <ArtifactCard
            key={m.id}
            title={a?.title ?? m.content}
            kind={a?.kind ?? metaKind ?? 'html'}
            meta={a ? t('Version {version}', { version: a.version }) : null}
            macId={macId}
            artifactId={typeof meta.artifactId === 'string' ? meta.artifactId : undefined}
            version={a?.version}
            onPress={
              typeof meta.artifactId === 'string'
                ? () => router.push({ pathname: '/artifact/[id]', params: { id: String(meta.artifactId), mac: macId, project: m.projectId } })
                : undefined
            }
          />
        )
      }
      case 'result_files':
        return <ChatMedia key={m.id} m={m} macId={macId} threadTitle={m.threadId === null ? plainTitle(String(meta.threadTitle ?? '')) : ''} />
      case 'status':
        return (
          <Txt key={m.id} size={13} color={c.muted}>
            {m.content}
          </Txt>
        )
      case 'error':
        return (
          <Txt key={m.id} size={14} color={c.danger}>
            {m.content}
          </Txt>
        )
      default:
        return (
          <View key={m.id} style={{ gap: 6 }}>
            {m.role === 'coordinator' ? <ThreadRefs m={m} threads={threads} macId={macId} /> : null}
            <Hold onHold={hold(m, plainText(m.content))} label={plainText(m.content)}>
              {m.content ? (
                <Markdown text={m.content} onLink={openLink} />
              ) : (
                <Txt size={16} color={c.ink} style={{ lineHeight: 24 }}>
                  …
                </Txt>
              )}
            </Hold>
            <Reactions m={m} align="start" onToggle={writable ? (e) => react(m, e) : undefined} />
          </View>
        )
    }
  })

  // Append open decisions without their own message at the bottom, so nothing gets lost
  const extra = (decisions ?? []).filter((d) => d.status === 'open' && !shownDecisions.has(d.id))
  return (
    <>
      {out}
      {transport ? extra.map((d) => <DecisionCard key={d.id} decision={d} transport={transport} threads={threads} onDecided={onDecided} />) : null}
      <MessageMenu
        target={menu}
        onClose={() => setMenu(null)}
        mine={menu ? reactionsOf(menu.message).filter((r) => r.by === 'user').map((r) => r.emoji) : []}
        onReact={writable ? react : undefined}
        onReply={onReply && !locked ? (text) => onReply(quoteFor(text)) : undefined}
        onDelete={writable ? (m) => transport && void act(() => transport.call('messages.delete', m.id)) : undefined}
        onEdit={writable ? (m, text) => transport && void act(() => transport.call('messages.edit', m.id, text)) : undefined}
      />
    </>
  )
}

/** Long press (with a light tap of the Taptic Engine) opens the message menu at the message's position. */
function Hold({ children, onHold, label }: { children: ReactNode; onHold: (rect: { y: number; height: number }) => void; label: string }) {
  const ref = useRef<ComponentRef<typeof View>>(null)
  const open = () => ref.current?.measureInWindow((_x, y, _w, height) => onHold({ y, height }))
  return (
    <Pressable
      ref={ref}
      delayLongPress={HOLD_DELAY}
      onLongPress={open}
      accessibilityLabel={label}
      accessibilityHint={t('Long press for reactions, reply and copy')}
      accessibilityActions={[{ name: 'longpress', label: t('Message actions') }]}
      onAccessibilityAction={open}
    >
      <HoldContext.Provider value={open}>{children}</HoldContext.Provider>
    </Pressable>
  )
}

interface Reaction {
  emoji: string
  by: 'user' | 'agent'
  name?: string
}

/** Reactions stored on the message (meta.reactions), as on the Mac. */
function reactionsOf(m: Message): Reaction[] {
  const raw = m.meta?.reactions
  if (!Array.isArray(raw)) return []
  return raw.filter((r): r is Reaction => !!r && typeof r === 'object' && typeof (r as Reaction).emoji === 'string' && ((r as Reaction).by === 'user' || (r as Reaction).by === 'agent'))
}

/** Pills below the message: emoji with count; your own is highlighted. Tapping takes yours back or joins in, as on the Mac. */
function Reactions({ m, align, onToggle }: { m: Message; align: 'start' | 'end'; onToggle?: (emoji: string) => void }) {
  const { c } = useTheme()
  const list = reactionsOf(m)
  if (!list.length) return null
  const groups = new Map<string, { count: number; mine: boolean; names: string[] }>()
  for (const r of list) {
    const g = groups.get(r.emoji) ?? { count: 0, mine: false, names: [] }
    g.count += 1
    if (r.by === 'user') g.mine = true
    else if (r.name) g.names.push(r.name)
    groups.set(r.emoji, g)
  }
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignSelf: align === 'end' ? 'flex-end' : 'flex-start' }}>
      {[...groups].map(([emoji, g]) => (
        <Pressable
          key={emoji}
          disabled={!onToggle}
          onPress={() => onToggle?.(emoji)}
          accessibilityRole="button"
          accessibilityLabel={[emoji, g.count > 1 ? String(g.count) : null, g.mine ? t('from you') : null, g.names.length ? g.names.join(', ') : null].filter(Boolean).join(', ')}
          style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 4, height: 30, paddingHorizontal: 10, borderRadius: 15, borderWidth: 1, borderColor: g.mine ? c.accent : c.line, backgroundColor: g.mine ? c.accentSoft : pressed ? c.hover : c.raised2 })}
        >
          <Txt size={15}>{emoji}</Txt>
          {g.count > 1 ? (
            <Txt size={13} color={c.muted}>
              {String(g.count)}
            </Txt>
          ) : null}
        </Pressable>
      ))}
    </View>
  )
}

/** Done notices of threads that a coordinator message already contains (meta.covers) are not shown twice (as on the desktop). */
function withoutCovered(messages: Message[]): Message[] {
  const covered = new Set<unknown>(messages.flatMap((m) => (m.role === 'coordinator' && Array.isArray(m.meta?.covers) ? m.meta.covers : [])))
  return covered.size ? messages.filter((m) => !(m.role === 'thread' && covered.has(m.id))) : messages
}

/** The phone shows attached images and videos and the note; a message with neither would be an empty gap. */
const hasText = (m: Message) => m.kind !== 'result_files' || !!m.content.trim() || attachedMedia(m).length > 0

const labelOf = (m: Message) => {
  if (m.kind === 'activity') return m.content
  if (m.kind === 'result_files') return toolImageNote(m.content)
  const meta = m.meta ?? {}
  return toolLabel(typeof meta.name === 'string' && meta.name ? meta.name : m.content.split(/[\s(]/)[0], meta.input)
}

/** One quiet line "23 steps" for everything between two answers. Tapping lists the steps in plain words, tapping a step shows its command and output. */
function StepsLine({ list }: { list: Message[] }) {
  const { c } = useTheme()
  const [open, setOpen] = useState(false)
  const count = stepCount(list)
  const label = tn(count, '{count} step', '{count} steps')
  const Chevron = open ? ChevronDown : ChevronRight
  return (
    <View style={{ gap: 4 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={label}
        onPress={() => setOpen((o) => !o)}
        hitSlop={12}
        style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', opacity: pressed ? 0.6 : 1 })}
      >
        <Txt size={14} color={c.muted}>
          {label}
        </Txt>
        <Chevron size={14} color={c.muted} strokeWidth={1.8} />
      </Pressable>
      {open ? (
        <View style={{ paddingLeft: 12, borderLeftWidth: 2, borderLeftColor: c.line2 }}>
          {stepRows(list, labelOf).map((r) => (
            <StepLine key={r.id} row={r} />
          ))}
        </View>
      ) : null}
    </View>
  )
}

function StepLine({ row }: { row: StepRow }) {
  const { c } = useTheme()
  const [open, setOpen] = useState(false)
  const text = row.count > 1 ? `${row.label} · ${row.count}×` : row.label
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={text}
        disabled={!row.details.length}
        onPress={() => setOpen((o) => !o)}
        style={({ pressed }) => ({ minHeight: 36, justifyContent: 'center', opacity: pressed ? 0.6 : 1 })}
      >
        <Txt size={14} color={open ? c.ink : c.muted} lines={1}>
          {text}
        </Txt>
      </Pressable>
      {open ? (
        <View style={{ gap: 8, marginBottom: 8, padding: 10, borderRadius: 12, borderWidth: 1, borderColor: c.line, backgroundColor: c.pop }}>
          {row.details.map((m) => (
            <Txt key={m.id} size={11.5} color={m.kind === 'tool_result' ? c.muted : c.ink} selectable lines={8} style={{ fontFamily: fonts.mono, lineHeight: 17 }}>
              {m.content.length > 1200 ? m.content.slice(0, 1200) + ' …' : m.content}
            </Txt>
          ))}
        </View>
      ) : null}
    </View>
  )
}

/** Small tile for an attachment of a user message: image or file icon and name. */
function AttachmentTile({ attachment }: { attachment: MessageAttachment }) {
  const { c } = useTheme()
  const name = attachment.kind === 'doc' ? attachment.label : (attachment.name ?? fileName(attachment.path))
  const Icon = attachment.kind === 'image' ? ImageIcon : attachment.kind === 'doc' ? FileText : FileIcon
  return (
    <View
      accessibilityLabel={attachment.kind === 'image' ? t('Image: {name}', { name }) : t('File: {name}', { name })}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 8, maxWidth: 220, paddingVertical: 8, paddingHorizontal: 10, borderRadius: 14, borderWidth: 1, borderColor: c.line, backgroundColor: c.pop }}
    >
      <View style={{ width: 28, height: 28, borderRadius: 8, backgroundColor: c.raised2, alignItems: 'center', justifyContent: 'center' }}>
        <Icon size={15} color={c.muted} strokeWidth={1.8} />
      </View>
      <Txt size={13} weight="medium" lines={1} style={{ flexShrink: 1 }}>
        {name}
      </Txt>
    </View>
  )
}

/** An approval word for word: it names the command. Otherwise the question in bold, the explanation in normal type, background behind "More" unless it mentions costs or loss. */
function DecisionText({ decision }: { decision: Decision }) {
  const { c } = useTheme()
  const [more, setMore] = useState(false)
  const ask = decisionAsk(decision)
  const words = advice(decision)
  const weighty = !!ask?.background && isWeighty(ask.background)
  if (decision.kind === 'permission')
    return (
      <Txt size={16} style={{ lineHeight: 23 }}>
        {decision.question}
      </Txt>
    )
  return (
    <View style={{ gap: 8 }}>
      {ask ? (
        <Txt size={17} weight="semibold" style={{ lineHeight: 23 }}>
          {plainBlock(ask.question)}
        </Txt>
      ) : (
        <Markdown text={decision.question} />
      )}
      {ask?.explanation ? <Markdown text={ask.explanation} /> : null}
      {ask?.background && (more || weighty) ? <Markdown text={ask.background} /> : null}
      {ask?.background && !weighty ? (
        <Pressable
          onPress={() => setMore(!more)}
          accessibilityRole="button"
          accessibilityState={{ expanded: more }}
          style={({ pressed }) => ({ minHeight: 36, alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 4, opacity: pressed ? 0.6 : 1 })}
        >
          <Txt size={14} color={c.muted}>
            {more ? t('Less') : t('More')}
          </Txt>
          <ChevronDown size={16} color={c.muted} strokeWidth={1.9} style={{ transform: [{ rotate: more ? '180deg' : '0deg' }] }} />
        </Pressable>
      ) : null}
      {words ? (
        <Txt size={14} color={c.muted}>
          {words}
        </Txt>
      ) : null}
    </View>
  )
}

/** Decision: question, options as plain choice rows or a custom answer, Apply (with Face ID) / Later. */
export function DecisionCard({ decision, transport, threads, onDecided }: { decision: Decision; transport: Transport; threads?: Thread[]; onDecided?: () => void }) {
  const { c } = useTheme()
  const act = useAction()
  const recommended = recommendedOption(decision)
  const [choice, setChoice] = useState<string | null>(recommended)
  const [later, setLater] = useState(false)
  /** null = no custom answer; otherwise free text instead of an option (like DecisionCard.tsx on the desktop). */
  const [free, setFree] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const from = decision.threadId ? threads?.find((x) => x.id === decision.threadId)?.title : null
  const open = decision.status === 'open'
  const kindLabel = decision.kind === 'permission' ? t('Approval') : decision.kind === 'harness_switch' ? t('Harness switch') : t('Decision')

  if (!open) {
    const closedKind = decision.kind === 'permission' || decision.kind === 'harness_switch' ? decision.kind : 'choice'
    const label = decision.options.find((o) => o.id === decision.answer)?.label ?? decision.answer
    return (
      <View style={{ gap: 2, paddingLeft: 12, borderLeftWidth: 2, borderLeftColor: c.line2 }}>
        <Txt size={12} color={c.muted}>
          {decision.status === 'cancelled' ? t(CLOSED_TEXT[closedKind].cancelled) : t(CLOSED_TEXT[closedKind].made)}
        </Txt>
        <Txt size={14.5} weight="medium">
          {shortQuestion(decision)}
        </Txt>
        {label ? (
          <Txt size={13.5} color={c.text2}>
            {`→ ${label}`}
          </Txt>
        ) : null}
      </View>
    )
  }

  if (later) {
    return (
      <Pressable
        onPress={() => setLater(false)}
        accessibilityRole="button"
        accessibilityLabel={t('Open decision: {question}', { question: shortQuestion(decision) })}
        style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 10 }}
      >
        <Dot kind="wait" />
        <Txt size={14} color={c.text2} lines={1} style={{ flex: 1 }}>
          {shortQuestion(decision)}
        </Txt>
        <Txt size={13} color={c.link}>
          {t('Open')}
        </Txt>
      </Pressable>
    )
  }

  const answer = free !== null ? free.trim() : choice
  const submit = async () => {
    if (!answer) return
    setBusy(true)
    const ok = await act(() => transport.call('decisions.answer', decision.id, answer), { confirm: t('Submit decision') })
    setBusy(false)
    if (ok) onDecided?.()
  }

  return (
    <View style={{ gap: 12, padding: 16, borderRadius: 20, borderWidth: 1, borderColor: c.line, backgroundColor: c.pop }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Dot kind="wait" size={7} />
        <Txt size={12.5} color={c.muted} lines={1} style={{ flex: 1 }}>
          {from ? t('{kind} · from “{thread}”', { kind: kindLabel, thread: from }) : kindLabel}
        </Txt>
      </View>
      <DecisionText decision={decision} />
      <View>
        {decision.options.map((o, i) => {
          const on = free === null && choice === o.id
          return (
            <Pressable
              key={o.id}
              onPress={() => {
                setFree(null)
                setChoice(o.id)
              }}
              accessibilityRole="radio"
              accessibilityLabel={o.id === recommended ? t('{label}, recommended', { label: o.label }) : o.label}
              accessibilityState={{ checked: on }}
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48, paddingVertical: 8, borderTopWidth: i === 0 ? 0 : 1, borderTopColor: c.line, opacity: pressed ? 0.7 : 1 })}
            >
              <Radio on={on} />
              <View style={{ flex: 1 }}>
                <Txt size={15} weight={on ? 'semibold' : 'regular'}>
                  {o.id === recommended ? t('{label} · recommended', { label: o.label }) : o.label}
                </Txt>
                {o.description ? (
                  <Txt size={13} color={c.muted}>
                    {o.description}
                  </Txt>
                ) : null}
              </View>
            </Pressable>
          )
        })}
      </View>
      {free === null ? (
        <Pressable onPress={() => setFree('')} accessibilityRole="button" accessibilityLabel={t('Write your own answer')} style={{ minHeight: 36, justifyContent: 'center', alignSelf: 'flex-start' }}>
          <Txt size={14} color={c.link}>
            {t('Your own answer')}
          </Txt>
        </Pressable>
      ) : (
        <TextInput
          autoFocus
          value={free}
          onChangeText={setFree}
          placeholder={t('Answer in your own words')}
          placeholderTextColor={c.muted}
          accessibilityLabel={t('Your own answer')}
          multiline
          style={{ minHeight: 44, borderWidth: 1, borderColor: c.line2, borderRadius: 14, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15, fontFamily: fonts.regular, color: c.ink, backgroundColor: c.bg }}
        />
      )}
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Button title={t('Submit')} onPress={() => void submit()} busy={busy} disabled={!answer} style={{ flex: 1, borderRadius: 22 }} />
        <Button title={t('Later')} variant="sec" onPress={() => setLater(true)} style={{ borderRadius: 22 }} />
      </View>
    </View>
  )
}

const openThread = (id: string, macId: string) => router.push({ pathname: '/thread/[id]', params: { id, mac: macId } })

/** Below a user message: where the coordinator passed it (new thread or existing one), one tap to the thread. */
function RoutedLines({ m, threads, macId }: { m: Message; threads?: Thread[]; macId: string }) {
  const { c } = useTheme()
  const list = routedThreadsOf(m.meta)
  if (!list.length) return null
  return (
    <View style={{ alignItems: 'flex-end', gap: 2 }}>
      {list.map((r) => {
        const title = threads?.find((x) => x.id === r.threadId)?.title ?? r.title
        const label = routedLabel({ action: r.action, title })
        return (
          <Pressable key={r.threadId} onPress={() => openThread(r.threadId, macId)} accessibilityRole="link" accessibilityLabel={label} hitSlop={6} style={{ flexDirection: 'row', alignItems: 'center', gap: 5, paddingVertical: 2 }}>
            <CornerDownRight size={13} color={c.muted} strokeWidth={1.8} />
            <Txt size={12.5} color={c.muted} lines={1}>
              {label}
            </Txt>
          </Pressable>
        )
      })}
    </View>
  )
}

/** Above a coordinator message about threads (done, question, error): the affected threads as small references. */
function ThreadRefs({ m, threads, macId }: { m: Message; threads?: Thread[]; macId: string }) {
  const { c } = useTheme()
  const raw = m.meta?.threadIds
  const ids = Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : []
  if (!ids.length) return null
  const titles = Array.isArray(m.meta?.threadTitles) ? (m.meta.threadTitles as unknown[]) : []
  if (m.meta?.digest === true)
    return (
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
        <MessageCircle size={12} color={c.muted} strokeWidth={1.8} />
        <Txt size={12.5} color={c.muted}>
          {tn(ids.length, '{count} thread', '{count} threads')}
        </Txt>
      </View>
    )
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 12, rowGap: 2 }}>
      {ids.map((id, i) => {
        const th = threads?.find((x) => x.id === id)
        const title = plainTitle(th?.title ?? (typeof titles[i] === 'string' ? (titles[i] as string) : 'Thread'))
        return (
          <Pressable key={id} onPress={() => openThread(id, macId)} accessibilityRole="link" accessibilityLabel={t('Open thread {title}', { title })} hitSlop={6} style={{ flexDirection: 'row', alignItems: 'center', gap: 5, maxWidth: '100%' }}>
            <MessageCircle size={12} color={c.muted} strokeWidth={1.8} />
            <Txt size={12.5} color={c.muted} lines={1}>
              {title}
            </Txt>
            {th ? <Dot kind={threadDot(th)} size={6} /> : null}
          </Pressable>
        )
      })}
    </View>
  )
}
