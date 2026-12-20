// Projekt + Koordinator (Project.dc.html, Kopf im Claude-Stil): Chat mit Entscheidungskarten, Threads, Dateien;
// Eingabe an den Koordinator. Menü über „…“; „+“ hängt Fotos und Dateien an.
import { useRef, useState } from 'react'
import { View, type ScrollViewInstance } from 'react-native'
import { router, useLocalSearchParams } from 'expo-router'
import type { Artifact, Decision, Device, Message, Project, Thread } from '@/api/contract'
import { THREAD_STATUS_LABELS } from '@/api/contract'
import { ArtifactCard } from '@/components/ArtifactThumb'
import { Composer } from '@/components/Composer'
import { MessageList } from '@/components/Messages'
import { Header, Screen } from '@/components/Screen'
import { BottomSheet, SheetList } from '@/components/Sheet'
import { Bar, Button, Dot, Empty, Group, HarnessBadge, Loading, Notice, Row, Segmented, Txt } from '@/components/ui'
import { afterSheet } from '@/lib/afterSheet'
import { harnessMeta, plural, relTime, statusDot } from '@/lib/format'
import { useAction } from '@/lib/useAction'
import { macIdByName } from '@/state/aggregate'
import { useMacData, useMacEvents } from '@/state/data'
import { useLiveMessages } from '@/state/live'
import { useRemote } from '@/state/remote'
import { useTheme } from '@/theme'

type Tab = 'chat' | 'threads' | 'files'

export default function ProjectScreen() {
  const { c } = useTheme()
  const { id, mac } = useLocalSearchParams<{ id: string; mac: string }>()
  const { conn, conns } = useRemote()
  const cn = conn(mac)
  const t = cn?.transport
  const act = useAction()
  const [tab, setTab] = useState<Tab>('chat')
  const [busy, setBusy] = useState(false)
  const [menu, setMenu] = useState(false)
  const [handoffSheet, setHandoffSheet] = useState(false)
  const [handoff, setHandoff] = useState<{ phase: string; percent: number } | null>(null)
  const scrollRef = useRef<ScrollViewInstance>(null)

  const project = useMacData<Project | undefined>(mac, `project:${id}`, async (tr) => (await tr.call('projects.list')).find((p) => p.id === id), (e) => e.type === 'projects.changed' || (e.type === 'project.updated' && e.projectId === id))
  const chat = useMacData<Message[]>(mac, `chat:${id}`, (tr) => tr.call('chat.list', id), (e) => e.type === 'chat.changed' && e.projectId === id)
  const threads = useMacData<Thread[]>(mac, `threads:${id}`, (tr) => tr.call('threads.list', id), (e) => e.type === 'thread.updated' && e.projectId === id)
  const decisions = useMacData<Decision[]>(mac, `decisions:${id}`, (tr) => tr.call('decisions.list', id), (e) => e.type === 'decision.updated' && e.projectId === id)
  const artifacts = useMacData<Artifact[]>(mac, `artifacts:${id}`, (tr) => tr.call('artifacts.list', id), (e) => e.type === 'chat.changed' && e.projectId === id)
  const devices = useMacData<Device[]>(mac, `devices:${handoffSheet}`, (tr) => (handoffSheet ? tr.call('devices.list') : Promise.resolve([])), (e) => e.type === 'devices.updated')
  const messages = useLiveMessages(mac, id, null, chat.data, () => void chat.reload())

  useMacEvents(mac, (e) => {
    if (e.type === 'coordinator.busy' && e.projectId === id) setBusy(e.busy)
    if (e.type === 'handoff.progress' && e.projectId === id) setHandoff(e.percent >= 100 ? null : { phase: e.phase, percent: e.percent })
  })

  const p = project.data
  const locked = p?.lockedByDevice ?? null
  const lockedMac = macIdByName(conns.map((x) => ({ conn: x })), locked)
  const list = threads.data ?? []
  const deviceName = cn?.mac.name ?? ''

  const send = async (text: string) => {
    if (!t) return false
    return act(() => t.call('chat.send', id, text))
  }
  const stop = () => t && void act(() => t.call('chat.stop', id), { confirm: 'Koordinator stoppen' })

  const startHandoff = async (deviceId: string) => {
    setHandoffSheet(false)
    if (!t) return
    const ok = await act(() => t.call('handoff.start', id, deviceId), { confirm: 'Projekt übertragen' })
    if (ok) setHandoff({ phase: 'Startet', percent: 0 })
  }

  return (
    <Screen
      scrollRef={scrollRef}
      onContentSizeChange={() => tab === 'chat' && scrollRef.current?.scrollToEnd({ animated: false })}
      gap={tab === 'chat' ? 16 : 12}
      header={
        <Header
          nav="back"
          title={p?.name ?? 'Projekt'}
          subtitle={`Koordinator · ${plural(list.length, 'Thread', 'Threads')}${deviceName ? ` · ${deviceName}` : ''}`}
          onNew={locked ? null : () => router.push({ pathname: '/new-thread', params: { mac, project: id } })}
          onMore={() => setMenu(true)}
        />
      }
      footer={
        tab === 'chat' ? (
          <Composer
            placeholder="Dem Koordinator schreiben …"
            context={[p?.name, deviceName].filter(Boolean).join(' · ') || null}
            attach={t ? { key: `${mac}:${id}`, transport: t, projectId: id } : null}
            plusTitle={p?.name}
            plusActions={[
              { id: 'new', label: 'Neuer Thread in diesem Projekt', disabledHint: locked ? `läuft auf ${locked}` : undefined },
              { id: 'handoff', label: 'Auf anderes Gerät übertragen', subtitle: 'Arbeitsstand und Worktrees mitnehmen', disabledHint: locked ? `läuft auf ${locked}` : undefined },
            ]}
            onPlusAction={(k) => {
              if (k === 'new') router.push({ pathname: '/new-thread', params: { mac, project: id } })
              if (k === 'handoff') afterSheet(() => setHandoffSheet(true))
            }}
            onSend={send}
            busy={busy}
            onStop={stop}
            lockedText={locked ? `Läuft auf ${locked} – hier nur lesen.` : !cn ? 'Mac nicht eingetragen.' : null}
            lockedAction={
              lockedMac ? <Button title={`Zu ${locked}`} height={36} variant="sec" onPress={() => router.replace({ pathname: '/project/[id]', params: { id, mac: lockedMac } })} /> : null
            }
          />
        ) : undefined
      }
    >
      <Segmented<Tab>
        value={tab}
        onChange={setTab}
        options={[
          { id: 'chat', label: 'Chat' },
          { id: 'threads', label: 'Threads' },
          { id: 'files', label: 'Dateien' },
        ]}
      />
      {cn?.state === 'offline' ? <Notice tone="error" text={cn.error ?? 'Mac nicht erreichbar.'} /> : null}
      {chat.error && !chat.data ? <Notice tone="error" text={chat.error} action="Erneut" onAction={() => void chat.reload()} /> : null}
      {handoff ? (
        <View style={{ gap: 6, padding: 12, borderRadius: 12, backgroundColor: c.accentSoft }}>
          <Txt size={13} color={c.link}>{`Übertragung: ${handoff.phase} · ${handoff.percent} %`}</Txt>
          <Bar value={handoff.percent / 100} />
        </View>
      ) : null}

      {tab === 'chat' ? (
        chat.loading && !chat.data ? (
          <Loading />
        ) : messages.length ? (
          <MessageList messages={messages} macId={mac} threads={list} decisions={decisions.data} artifacts={artifacts.data} transport={t} onDecided={() => void decisions.reload()} />
        ) : (
          <Empty text="Noch keine Nachrichten. Schreib dem Koordinator, was erledigt werden soll." />
        )
      ) : null}
      {tab === 'chat' && busy ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Dot kind="run" />
          <Txt size={13} color={c.muted}>
            Koordinator arbeitet …
          </Txt>
        </View>
      ) : null}

      {tab === 'threads' ? (
        list.length ? (
          <Group>
            {[...list]
              .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
              .map((th, i) => (
                <Row
                  key={th.id}
                  first={i === 0}
                  left={<HarnessBadge harness={th.harness} />}
                  title={th.title}
                  subtitle={[THREAD_STATUS_LABELS[th.status], harnessMeta(th.harness).label, relTime(th.updatedAt)].join(' · ')}
                  right={<Dot kind={statusDot(th.status)} />}
                  onPress={() => router.push({ pathname: '/thread/[id]', params: { id: th.id, mac } })}
                />
              ))}
          </Group>
        ) : threads.loading ? (
          <Loading />
        ) : (
          <Empty text="Noch keine Threads in diesem Projekt." />
        )
      ) : null}

      {tab === 'files' ? (
        artifacts.loading && !artifacts.data ? (
          <Loading />
        ) : artifacts.data?.length ? (
          artifacts.data.map((a) => (
            <ArtifactCard
              key={a.id}
              title={a.title}
              kind={a.kind}
              meta={`Version ${a.version} · ${relTime(a.createdAt)}`}
              macId={mac}
              artifactId={a.id}
              version={a.version}
              onPress={() => router.push({ pathname: '/artifact/[id]', params: { id: a.id, mac, project: id } })}
            />
          ))
        ) : (
          <Empty text={artifacts.error ?? 'Noch keine Artefakte in diesem Projekt.'} />
        )
      ) : null}

      <BottomSheet visible={menu} onClose={() => setMenu(false)} title={p?.name}>
        <SheetList
          items={[
            { id: 'new', label: 'Neuer Thread in diesem Projekt', disabledHint: locked ? `läuft auf ${locked}` : undefined },
            { id: 'handoff', label: 'Auf anderes Gerät übertragen', subtitle: 'Arbeitsstand und Worktrees mitnehmen', disabledHint: locked ? `läuft auf ${locked}` : undefined },
            { id: 'stop', label: 'Koordinator stoppen', danger: true },
          ]}
          onSelect={(k) => {
            setMenu(false)
            if (k === 'new') router.push({ pathname: '/new-thread', params: { mac, project: id } })
            if (k === 'handoff') afterSheet(() => setHandoffSheet(true))
            if (k === 'stop') stop()
          }}
        />
      </BottomSheet>

      <BottomSheet visible={handoffSheet} onClose={() => setHandoffSheet(false)} title="Wohin übertragen?">
        {devices.loading ? (
          <Loading />
        ) : (
          <SheetList
            items={(devices.data ?? [])
              .filter((d) => !d.isSelf)
              .map((d) => ({
                id: d.id,
                label: d.name,
                subtitle: d.tailscaleIp ?? d.hostname,
                disabledHint: !d.online ? 'offline' : !d.leitstandRunning ? 'Alraune läuft dort nicht' : undefined,
              }))}
            onSelect={(deviceId) => void startHandoff(deviceId)}
          />
        )}
      </BottomSheet>
    </Screen>
  )
}
