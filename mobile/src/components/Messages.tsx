// Nachrichten im Koordinator-Chat und im Thread: Blasen, Antworten, Thread-/Artefakt-Karten, Entscheidungen, Aktivität.
import { useState } from 'react'
import { Pressable, TextInput, View } from 'react-native'
import { router } from 'expo-router'
import { ChevronRight, FileText, Wrench } from 'lucide-react-native'
import type { Decision, Message, Thread } from '@/api/contract'
import { harnessMeta, statusDot } from '@/lib/format'
import { useAction } from '@/lib/useAction'
import type { Transport } from '@/api/transport'
import { fonts, useTheme } from '@/theme'
import { Button, Card, Dot, HarnessBadge, OptionCard, Tag, Txt } from './ui'

/** Kopfzeile „A Koordinator“ bzw. Harness-Kachel + Name. */
function Who({ role, harness }: { role: Message['role']; harness?: string }) {
  const { c } = useTheme()
  if (role === 'thread' && harness) {
    return (
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <HarnessBadge harness={harness} size={22} />
        <Txt size={13} weight="semibold">
          {harnessMeta(harness).label}
        </Txt>
      </View>
    )
  }
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      <View style={{ width: 22, height: 22, borderRadius: 7, backgroundColor: c.ink, alignItems: 'center', justifyContent: 'center' }}>
        <Txt size={11} weight="bold" color={c.bg} style={{ fontFamily: fonts.displayBold }}>
          A
        </Txt>
      </View>
      <Txt size={13} weight="semibold">
        {role === 'system' ? 'System' : 'Koordinator'}
      </Txt>
    </View>
  )
}

export function MessageList({
  messages,
  macId,
  threads,
  decisions,
  harness,
  transport,
  onDecided,
}: {
  messages: Message[]
  macId: string
  threads?: Thread[]
  decisions?: Decision[]
  /** Harness des Threads (Thread-Ansicht), für die Kopfzeile von Antworten. */
  harness?: string
  transport?: Transport
  onDecided?: () => void
}) {
  const { c } = useTheme()
  const shownDecisions = new Set<string>()
  const out = messages.map((m, i) => {
    const prev = messages[i - 1]
    const showWho = m.role !== 'user' && (!prev || prev.role !== m.role || prev.kind === 'decision_card')
    const meta = m.meta ?? {}
    if (m.role === 'user') {
      return (
        <View key={m.id} style={{ alignSelf: 'flex-end', maxWidth: '82%', backgroundColor: c.bubble, borderRadius: 20, borderBottomRightRadius: 6, paddingVertical: 10, paddingHorizontal: 14 }}>
          <Txt selectable>{m.content}</Txt>
        </View>
      )
    }
    let body: React.ReactNode
    switch (m.kind) {
      case 'thread_card': {
        const t = threads?.find((x) => x.id === meta.threadId)
        body = (
          <Card
            label={`Thread ${t?.title ?? m.content} öffnen`}
            onPress={typeof meta.threadId === 'string' ? () => router.push({ pathname: '/thread/[id]', params: { id: String(meta.threadId), mac: macId } }) : undefined}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12 }}
          >
            <HarnessBadge harness={t?.harness ?? 'claude-code'} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Txt size={14.5} weight="semibold" lines={1}>
                {t?.title ?? m.content}
              </Txt>
              <Txt size={12.5} color={c.muted} lines={1}>
                {t ? [harnessMeta(t.harness).label, t.stepText].filter(Boolean).join(' · ') : 'Thread'}
              </Txt>
            </View>
            {t ? <Dot kind={statusDot(t.status)} /> : null}
          </Card>
        )
        break
      }
      case 'decision_card': {
        const d = decisions?.find((x) => x.id === meta.decisionId)
        if (d) shownDecisions.add(d.id)
        body = d && transport ? <DecisionCard decision={d} transport={transport} threads={threads} onDecided={onDecided} /> : <Txt color={c.text2}>{m.content}</Txt>
        break
      }
      case 'artifact':
        body = (
          <Card
            label={`Artefakt ${m.content} öffnen`}
            onPress={
              typeof meta.artifactId === 'string'
                ? () => router.push({ pathname: '/artifact/[id]', params: { id: String(meta.artifactId), mac: macId, project: m.projectId } })
                : undefined
            }
            style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 10 }}
          >
            <View style={{ width: 56, height: 56, borderRadius: 10, backgroundColor: c.raised2, alignItems: 'center', justifyContent: 'center' }}>
              <FileText size={22} color={c.muted} strokeWidth={1.8} />
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Txt size={14.5} weight="semibold" lines={1}>
                {m.content}
              </Txt>
              <Txt size={12.5} color={c.muted}>
                Artefakt
              </Txt>
            </View>
            <ChevronRight size={18} color={c.muted} strokeWidth={1.8} />
          </Card>
        )
        break
      case 'tool_use':
      case 'tool_result':
      case 'activity':
        return (
          <View key={m.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10, paddingHorizontal: 12, borderRadius: 12, backgroundColor: c.raised }}>
            <Wrench size={15} color={c.muted} strokeWidth={1.8} />
            <Txt size={13} color={c.muted} lines={2} style={{ flex: 1, fontFamily: m.kind === 'activity' ? fonts.regular : fonts.mono }}>
              {m.content}
            </Txt>
          </View>
        )
      case 'status':
      case 'result_files':
        return (
          <Txt key={m.id} size={13} color={c.muted}>
            {m.content}
          </Txt>
        )
      case 'error':
        return (
          <View key={m.id} style={{ padding: 12, borderRadius: 12, backgroundColor: c.dangerBg }}>
            <Txt size={13.5} color={c.danger}>
              {m.content}
            </Txt>
          </View>
        )
      default:
        body = (
          <Txt color={c.text2} selectable>
            {m.content || '…'}
          </Txt>
        )
    }
    return (
      <View key={m.id} style={{ gap: 8 }}>
        {showWho ? <Who role={m.role} harness={harness} /> : null}
        {body}
      </View>
    )
  })

  // Offene Entscheidungen ohne eigene Nachricht unten anhängen, damit nichts untergeht
  const extra = (decisions ?? []).filter((d) => d.status === 'open' && !shownDecisions.has(d.id))
  return (
    <>
      {out}
      {transport
        ? extra.map((d) => (
            <View key={d.id} style={{ gap: 8 }}>
              <Who role="coordinator" />
              <DecisionCard decision={d} transport={transport} threads={threads} onDecided={onDecided} />
            </View>
          ))
        : null}
    </>
  )
}

/** Entscheidungskarte (Project.dc.html): Frage, Optionen als Radio oder eigene Antwort, Übernehmen (mit Face ID) / Später. */
export function DecisionCard({ decision, transport, threads, onDecided }: { decision: Decision; transport: Transport; threads?: Thread[]; onDecided?: () => void }) {
  const { c } = useTheme()
  const act = useAction()
  const recommended = decision.recommendation ?? decision.options.find((o) => o.recommended)?.id ?? null
  const [choice, setChoice] = useState<string | null>(recommended)
  const [later, setLater] = useState(false)
  /** null = keine eigene Antwort; sonst Freitext statt Option (wie DecisionCard.tsx im Desktop). */
  const [free, setFree] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const from = decision.threadId ? threads?.find((t) => t.id === decision.threadId)?.title : null
  const open = decision.status === 'open'

  if (!open) {
    const label = decision.options.find((o) => o.id === decision.answer)?.label ?? decision.answer
    return (
      <Card style={{ gap: 6 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Tag variant="ok">{decision.status === 'cancelled' ? 'Abgebrochen' : 'Entschieden'}</Tag>
        </View>
        <Txt size={14.5} weight="semibold">
          {decision.question}
        </Txt>
        {label ? (
          <Txt size={13} color={c.muted}>
            {label}
          </Txt>
        ) : null}
      </Card>
    )
  }

  if (later) {
    return (
      <Pressable onPress={() => setLater(false)} accessibilityRole="button" accessibilityLabel={`Entscheidung öffnen: ${decision.question}`} style={{ minHeight: 44, justifyContent: 'center' }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Tag variant="warn">Entscheidung offen</Tag>
          <Txt size={13} color={c.muted} lines={1} style={{ flex: 1 }}>
            {decision.question}
          </Txt>
        </View>
      </Pressable>
    )
  }

  const answer = free !== null ? free.trim() : choice
  const submit = async () => {
    if (!answer) return
    setBusy(true)
    const ok = await act(() => transport.call('decisions.answer', decision.id, answer), { confirm: 'Entscheidung übernehmen' })
    setBusy(false)
    if (ok) onDecided?.()
  }

  return (
    <Card tone="pop" style={{ gap: 12 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Tag variant="warn">{decision.kind === 'permission' ? 'Freigabe' : decision.kind === 'harness_switch' ? 'Harness-Wechsel' : 'Entscheidung'}</Tag>
        {from ? (
          <Txt size={12} color={c.muted} lines={1} style={{ flex: 1 }}>
            aus „{from}“
          </Txt>
        ) : null}
      </View>
      <Txt size={16} weight="semibold" style={{ lineHeight: 21 }}>
        {decision.question}
      </Txt>
      <View style={{ gap: 8 }}>
        {decision.options.map((o) => (
          <OptionCard
            key={o.id}
            on={free === null && choice === o.id}
            onPress={() => {
              setFree(null)
              setChoice(o.id)
            }}
            title={o.id === recommended ? `${o.label} · empfohlen` : o.label}
            subtitle={o.description}
          />
        ))}
      </View>
      {free === null ? (
        <Pressable onPress={() => setFree('')} accessibilityRole="button" accessibilityLabel="Eigene Antwort schreiben" style={{ minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' }}>
          <Txt size={13.5} color={c.link}>
            Eigene Antwort
          </Txt>
        </Pressable>
      ) : (
        <TextInput
          autoFocus
          value={free}
          onChangeText={setFree}
          placeholder="Antwort in eigenen Worten"
          placeholderTextColor={c.muted}
          accessibilityLabel="Eigene Antwort"
          multiline
          style={{ minHeight: 44, borderWidth: 1, borderColor: c.line2, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15, fontFamily: fonts.regular, color: c.ink, backgroundColor: c.bg }}
        />
      )}
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Button title="Übernehmen" onPress={() => void submit()} busy={busy} disabled={!answer} style={{ flex: 1 }} />
        <Button title="Später" variant="sec" onPress={() => setLater(true)} />
      </View>
    </Card>
  )
}
