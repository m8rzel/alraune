// Thread im Stil der Claude-iOS-App: kleiner Titel mit Projekt · Mac, Verlauf als Fließtext und Blasen, Eingabe unten.
// Mac, Branch, Status und Modell sowie Stoppen und „als gelesen markieren“ liegen im „…“-Sheet. Stoppen mit Face ID.
// „+“ hängt Fotos und Dateien an; Modell wechseln und Verschieben gibt es in „+“ und „…“.
import { useEffect, useRef, useState } from 'react'
import { View, type ScrollViewInstance } from 'react-native'
import { router, useLocalSearchParams } from 'expo-router'
import { Check } from 'lucide-react-native'
import { INBOX_NAME, INBOX_PROJECT_ID, THREAD_STATUS_LABELS, type Artifact, type Project, type ThreadDetail } from '@/api/contract'
import { Composer } from '@/components/Composer'
import { MessageList } from '@/components/Messages'
import { ModelSheet, MoveSheet } from '@/components/ThreadSheets'
import { Header, Screen } from '@/components/Screen'
import { BottomSheet, SheetInfo, SheetList } from '@/components/Sheet'
import { Dot, Loading, Notice, Txt } from '@/components/ui'
import { afterSheet } from '@/lib/afterSheet'
import { effortLabel, harnessMeta } from '@/lib/format'
import { useAction } from '@/lib/useAction'
import { useMacData } from '@/state/data'
import { useLiveMessages } from '@/state/live'
import { useRemote } from '@/state/remote'
import { useTheme } from '@/theme'

export default function ThreadScreen() {
  const { c } = useTheme()
  const { id, mac } = useLocalSearchParams<{ id: string; mac: string }>()
  const { conn, demo } = useRemote()
  const cn = conn(mac)
  const t = cn?.transport
  const act = useAction()
  const scrollRef = useRef<ScrollViewInstance>(null)
  const [sheet, setSheet] = useState(false)
  const [modelSheet, setModelSheet] = useState(false)
  const [moveSheet, setMoveSheet] = useState(false)

  const detail = useMacData<ThreadDetail>(
    mac,
    `thread:${id}`,
    (tr) => tr.call('threads.get', id),
    (e) => (e.type === 'thread.updated' || e.type === 'checklist.updated' || e.type === 'decision.updated') && e.threadId === id
  )
  const th = detail.data?.thread
  const projects = useMacData<Project[]>(mac, 'projects', (tr) => tr.call('projects.list'), (e) => e.type === 'projects.changed' || e.type === 'project.updated')
  const project = projects.data?.find((p) => p.id === th?.projectId)
  // „Ohne Projekt“ steht nicht in projects.list
  const projectLabel = th?.projectId === INBOX_PROJECT_ID ? INBOX_NAME : project?.name
  const artifacts = useMacData<Artifact[]>(mac, `artifacts:${th?.projectId ?? ''}`, (tr) => (th?.projectId ? tr.call('artifacts.list', th.projectId) : Promise.resolve([])), (e) => e.type === 'message.created' && e.projectId === th?.projectId)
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
  const markRead = () => t && void act(() => t.call('threads.markRead', id)).then((ok) => ok && void detail.reload())

  const model = th ? [harnessMeta(th.harness).label, th.model, th.effort ? effortLabel(th.effort) : null].filter(Boolean).join(' · ') : ''
  const where = [projectLabel, cn?.mac.name, demo ? 'Demo' : null].filter(Boolean).join(' · ')

  // Gemeinsame Aktionen für „+“ und „…“; das zweite Sheet erst öffnen, wenn das erste zu ist
  const threadActions = [
    { id: 'model', label: 'Modell wechseln', subtitle: model || null, disabledHint: th ? undefined : 'lädt …' },
    { id: 'move', label: 'In anderes Projekt verschieben', subtitle: projectLabel ?? null, disabledHint: locked ? `läuft auf ${locked}` : undefined },
  ]
  const runThreadAction = (k: string) => {
    if (k === 'model') afterSheet(() => setModelSheet(true))
    if (k === 'move') afterSheet(() => setMoveSheet(true))
  }

  return (
    <Screen
      scrollRef={scrollRef}
      onContentSizeChange={() => scrollRef.current?.scrollToEnd({ animated: false })}
      gap={18}
      header={
        <Header
          nav="back"
          title={th?.title ?? 'Thread'}
          subtitle={where}
          onNew={() => router.push({ pathname: '/new-thread', params: { mac, ...(th?.projectId ? { project: th.projectId } : {}) } })}
          onMore={() => setSheet(true)}
        />
      }
      footer={
        <Composer
          placeholder="Antworten …"
          context={th ? [projectLabel, cn?.mac.name, th.model].filter(Boolean).join(' · ') : null}
          attach={t && th ? { key: `${mac}:${th.projectId}`, transport: t, projectId: th.projectId } : null}
          plusTitle={th?.title ?? 'Thread'}
          plusActions={threadActions}
          onPlusAction={runThreadAction}
          onSend={send}
          busy={running}
          onStop={stop}
          lockedText={locked ? `Läuft auf ${locked} – hier nur lesen.` : null}
        />
      }
    >
      {cn?.state === 'offline' ? <Notice tone="error" text={cn.error ?? 'Mac nicht erreichbar.'} /> : null}
      {detail.error && !detail.data ? <Notice tone="error" text={detail.error} action="Erneut" onAction={() => void detail.reload()} /> : null}
      {detail.loading && !detail.data ? <Loading /> : null}

      {checklist.length ? (
        <View style={{ gap: 8, paddingLeft: 12, borderLeftWidth: 2, borderLeftColor: c.line2 }}>
          <Txt size={12.5} color={c.muted}>{`Fortschritt · ${done} von ${checklist.length}`}</Txt>
          {checklist.map((item) => (
            <View key={item.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <View style={{ width: 16, alignItems: 'center' }}>
                {item.state === 'done' ? (
                  <Check size={15} color={c.ok} strokeWidth={2} />
                ) : item.state === 'doing' ? (
                  <Dot kind="run" size={7} />
                ) : (
                  <View style={{ width: 13, height: 13, borderRadius: 7, borderWidth: 1.5, borderColor: c.line2 }} />
                )}
              </View>
              <Txt size={14} weight={item.state === 'doing' ? 'medium' : 'regular'} color={item.state === 'todo' ? c.muted : c.ink} style={{ flex: 1 }}>
                {item.text}
              </Txt>
            </View>
          ))}
        </View>
      ) : null}

      {th ? <MessageList messages={messages} macId={mac} decisions={detail.data?.decisions} artifacts={artifacts.data} transport={t} onDecided={() => void detail.reload()} /> : null}

      {running && th?.stepText ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Dot kind="run" size={7} />
          <Txt size={13.5} color={c.muted} lines={1} style={{ flex: 1 }}>{`Arbeitet … ${th.stepText}`}</Txt>
        </View>
      ) : null}

      <BottomSheet visible={sheet} onClose={() => setSheet(false)} title={th?.title ?? 'Thread'}>
        <SheetInfo
          rows={[
            ...(cn
              ? [
                  {
                    label: 'Mac',
                    value: `${cn.mac.name}${cn.state === 'online' ? '' : cn.state === 'connecting' ? ' · verbinde …' : ' · offline'}`,
                    onPress: () => {
                      setSheet(false)
                      router.push({ pathname: '/device/[mac]', params: { mac } })
                    },
                  },
                ]
              : []),
            ...(th?.branch ? [{ label: 'Branch', value: th.branch }] : []),
            ...(th ? [{ label: 'Status', value: THREAD_STATUS_LABELS[th.status] }] : []),
            ...(model ? [{ label: 'Modell', value: model }] : []),
          ]}
        />
        <SheetList
          items={[
            { id: 'read', label: 'Als gelesen markieren', disabledHint: th && !th.unread ? 'schon gelesen' : undefined },
            ...(project ? [{ id: 'project', label: 'Projekt öffnen', subtitle: project.name }] : []),
            ...threadActions,
            { id: 'stop', label: 'Thread stoppen', danger: true, disabledHint: running ? undefined : 'läuft gerade nicht' },
          ]}
          onSelect={(k) => {
            setSheet(false)
            if (k === 'read') markRead()
            if (k === 'project' && project) router.push({ pathname: '/project/[id]', params: { id: project.id, mac } })
            if (k === 'stop') stop()
            runThreadAction(k)
          }}
        />
      </BottomSheet>

      <ModelSheet visible={modelSheet} onClose={() => setModelSheet(false)} macId={mac} thread={th} transport={t} onDone={() => void detail.reload()} />
      <MoveSheet visible={moveSheet} onClose={() => setMoveSheet(false)} macId={mac} threadId={id} transport={t} onMoved={() => void detail.reload()} />
    </Screen>
  )
}
