// Thread (Thread.dc.html): Gerät/Branch, Fortschritt, Verlauf mit Live-Text, Eingabe; Stoppen mit Face ID.
import { useEffect, useRef } from 'react'
import { View, type ScrollViewInstance } from 'react-native'
import { router, useLocalSearchParams } from 'expo-router'
import { Check, ChevronLeft, GitBranch } from 'lucide-react-native'
import { THREAD_STATUS_LABELS, type Project, type ThreadDetail } from '@/api/contract'
import { Composer } from '@/components/Composer'
import { MessageList } from '@/components/Messages'
import { Screen, TopBar } from '@/components/Screen'
import { Card, Chip, Dot, IconButton, Loading, Notice, Pill, Tag, Txt } from '@/components/ui'
import { effortLabel, harnessMeta, statusDot } from '@/lib/format'
import { useAction } from '@/lib/useAction'
import { useMacData } from '@/state/data'
import { useLiveMessages } from '@/state/live'
import { useRemote } from '@/state/remote'
import { useTheme } from '@/theme'

export default function ThreadScreen() {
  const { c } = useTheme()
  const { id, mac } = useLocalSearchParams<{ id: string; mac: string }>()
  const { conn } = useRemote()
  const cn = conn(mac)
  const t = cn?.transport
  const act = useAction()
  const scrollRef = useRef<ScrollViewInstance>(null)

  const detail = useMacData<ThreadDetail>(
    mac,
    `thread:${id}`,
    (tr) => tr.call('threads.get', id),
    (e) => (e.type === 'thread.updated' || e.type === 'checklist.updated' || e.type === 'decision.updated') && e.threadId === id
  )
  const th = detail.data?.thread
  const projects = useMacData<Project[]>(mac, 'projects', (tr) => tr.call('projects.list'), (e) => e.type === 'projects.changed' || e.type === 'project.updated')
  const project = projects.data?.find((p) => p.id === th?.projectId)
  const messages = useLiveMessages(mac, th?.projectId, id, detail.data?.messages, () => void detail.reload())

  // Beim Öffnen als gelesen markieren
  const unread = !!th?.unread
  useEffect(() => {
    if (unread && t) void t.call('threads.markRead', id).catch(() => {})
  }, [unread, t, id])

  const checklist = detail.data?.checklist ?? []
  const done = checklist.filter((x) => x.state === 'done').length
  const running = th?.status === 'running' || th?.status === 'queued'
  const locked = project?.lockedByDevice ?? null

  const send = async (text: string) => (t ? act(() => t.call('threads.send', id, text)) : false)
  const stop = () => t && void act(() => t.call('threads.stop', id), { confirm: 'Thread stoppen' })

  const model = [th?.model, th?.effort ? effortLabel(th.effort) : null].filter(Boolean).join(' · ')

  return (
    <Screen
      scrollRef={scrollRef}
      onContentSizeChange={() => scrollRef.current?.scrollToEnd({ animated: false })}
      gap={14}
      top={
        <>
          <TopBar
            left={<IconButton label="Zurück" onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))} icon={<ChevronLeft size={24} color={c.ink} strokeWidth={1.8} />} />}
            title={th?.title ?? 'Thread'}
            subtitle={[project?.name, th ? harnessMeta(th.harness).label : null, th?.model].filter(Boolean).join(' · ')}
          />
          <View style={{ paddingHorizontal: 16, paddingBottom: 8, flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
            {cn ? (
              <Chip icon={<Dot kind={cn.state === 'online' ? (running ? 'run' : 'off') : 'err'} />} onPress={() => router.push({ pathname: '/device/[mac]', params: { mac } })} label={`Gerät ${cn.mac.name} öffnen`}>
                {cn.mac.name}
              </Chip>
            ) : null}
            {th?.branch ? <Chip icon={<GitBranch size={13} color={c.text2} strokeWidth={1.8} />}>{th.branch}</Chip> : null}
            {th ? <Tag variant={statusDot(th.status) === 'wait' ? 'warn' : statusDot(th.status) === 'err' ? 'danger' : 'default'}>{THREAD_STATUS_LABELS[th.status]}</Tag> : null}
          </View>
        </>
      }
      footer={
        <Composer
          placeholder="Nachricht an den Thread …"
          onSend={send}
          busy={running}
          onStop={stop}
          lockedText={locked ? `Läuft auf ${locked} – hier nur lesen.` : null}
          pills={model ? <Pill>{model}</Pill> : null}
        />
      }
    >
      {cn?.state === 'offline' ? <Notice tone="error" text={cn.error ?? 'Mac nicht erreichbar.'} /> : null}
      {detail.error && !detail.data ? <Notice tone="error" text={detail.error} action="Erneut" onAction={() => void detail.reload()} /> : null}
      {detail.loading && !detail.data ? <Loading /> : null}

      {checklist.length ? (
        <Card style={{ gap: 8, paddingVertical: 12 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            <Txt size={14} weight="semibold" style={{ flex: 1 }}>
              Fortschritt
            </Txt>
            <Txt size={12} color={c.muted}>{`${done} / ${checklist.length}`}</Txt>
          </View>
          {checklist.map((item) => (
            <View key={item.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <View style={{ width: 16, alignItems: 'center' }}>
                {item.state === 'done' ? (
                  <Check size={16} color={c.ok} strokeWidth={2} />
                ) : item.state === 'doing' ? (
                  <Dot kind="run" />
                ) : (
                  <View style={{ width: 16, height: 16, borderRadius: 8, borderWidth: 1.5, borderColor: c.line2 }} />
                )}
              </View>
              <Txt size={14} weight={item.state === 'doing' ? 'semibold' : 'regular'} color={item.state === 'todo' ? c.muted : c.ink} style={{ flex: 1 }}>
                {item.text}
              </Txt>
            </View>
          ))}
        </Card>
      ) : null}

      {th ? (
        <MessageList messages={messages} macId={mac} decisions={detail.data?.decisions} harness={th.harness} transport={t} onDecided={() => void detail.reload()} />
      ) : null}

      {running && th?.stepText ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Dot kind="run" />
          <Txt size={13} color={c.muted} lines={1} style={{ flex: 1 }}>{`Arbeitet … ${th.stepText}`}</Txt>
        </View>
      ) : null}
    </Screen>
  )
}
