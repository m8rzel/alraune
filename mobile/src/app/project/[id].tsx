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
import { harnessMeta, relTime, statusDot } from '@/lib/format'
import { useAction } from '@/lib/useAction'
import { macIdByName } from '@/state/aggregate'
import { useMacData, useMacEvents } from '@/state/data'
import { useLiveMessages } from '@/state/live'
import { useRemote } from '@/state/remote'
import { useTheme } from '@/theme'
import { t, tn } from '@/i18n'

type Tab = 'chat' | 'threads' | 'files'

export default function ProjectScreen() {
  const { c } = useTheme()
  const { id, mac } = useLocalSearchParams<{ id: string; mac: string }>()
  const { conn, conns } = useRemote()
  const cn = conn(mac)
  const tp = cn?.transport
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
    if (!tp) return false
    return act(() => tp.call('chat.send', id, text))
  }
  const stop = () => tp && void act(() => tp.call('chat.stop', id), { confirm: t('Stop coordinator') })

  const startHandoff = async (deviceId: string) => {
    setHandoffSheet(false)
    if (!tp) return
    const ok = await act(() => tp.call('handoff.start', id, deviceId), { confirm: t('Transfer project') })
    if (ok) setHandoff({ phase: t('Starting'), percent: 0 })
  }

  return (
    <Screen
      scrollRef={scrollRef}
      onContentSizeChange={() => tab === 'chat' && scrollRef.current?.scrollToEnd({ animated: false })}
      gap={tab === 'chat' ? 16 : 12}
      header={
        <Header
          nav="back"
          title={p?.name ?? t('Project')}
          subtitle={`${t('Coordinator')} · ${tn(list.length, '{count} thread', '{count} threads')}${deviceName ? ` · ${deviceName}` : ''}`}
          onNew={locked ? null : () => router.push({ pathname: '/new-thread', params: { mac, project: id } })}
          onMore={() => setMenu(true)}
        />
      }
      footer={
        tab === 'chat' ? (
          <Composer
            placeholder={t('Write to the coordinator …')}
            context={[p?.name, deviceName].filter(Boolean).join(' · ') || null}
            attach={tp ? { key: `${mac}:${id}`, transport: tp, projectId: id } : null}
            plusTitle={p?.name}
            plusActions={[
              { id: 'new', label: t('New thread in this project'), disabledHint: locked ? t('running on {device}', { device: locked }) : undefined },
              { id: 'handoff', label: t('Transfer to another device'), subtitle: t('Take the working state and worktrees along'), disabledHint: locked ? t('running on {device}', { device: locked }) : undefined },
            ]}
            onPlusAction={(k) => {
              if (k === 'new') router.push({ pathname: '/new-thread', params: { mac, project: id } })
              if (k === 'handoff') afterSheet(() => setHandoffSheet(true))
            }}
            onSend={send}
            busy={busy}
            onStop={stop}
            lockedText={locked ? t('Running on {device} – read-only here.', { device: locked }) : !cn ? t('Mac not added.') : null}
            lockedAction={
              lockedMac ? <Button title={t('Go to {device}', { device: locked })} height={36} variant="sec" onPress={() => router.replace({ pathname: '/project/[id]', params: { id, mac: lockedMac } })} /> : null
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
          { id: 'files', label: t('Files') },
        ]}
      />
      {cn?.state === 'offline' ? <Notice tone="error" text={cn.error ?? t('Mac unreachable.')} /> : null}
      {chat.error && !chat.data ? <Notice tone="error" text={chat.error} action={t('Retry')} onAction={() => void chat.reload()} /> : null}
      {handoff ? (
        <View style={{ gap: 6, padding: 12, borderRadius: 12, backgroundColor: c.accentSoft }}>
          <Txt size={13} color={c.link}>{t('Transfer: {phase} · {percent} %', { phase: handoff.phase, percent: handoff.percent })}</Txt>
          <Bar value={handoff.percent / 100} />
        </View>
      ) : null}

      {tab === 'chat' ? (
        chat.loading && !chat.data ? (
          <Loading />
        ) : messages.length ? (
          <MessageList messages={messages} macId={mac} threads={list} decisions={decisions.data} artifacts={artifacts.data} transport={tp} onDecided={() => void decisions.reload()} />
        ) : (
          <Empty text={t('No messages yet. Tell the coordinator what needs to get done.')} />
        )
      ) : null}
      {tab === 'chat' && busy ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Dot kind="run" />
          <Txt size={13} color={c.muted}>
            {t('Coordinator is working …')}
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
                  subtitle={[t(THREAD_STATUS_LABELS[th.status]), harnessMeta(th.harness).label, relTime(th.updatedAt)].join(' · ')}
                  right={<Dot kind={statusDot(th.status)} />}
                  onPress={() => router.push({ pathname: '/thread/[id]', params: { id: th.id, mac } })}
                />
              ))}
          </Group>
        ) : threads.loading ? (
          <Loading />
        ) : (
          <Empty text={t('No threads in this project yet.')} />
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
              meta={`${t('Version {version}', { version: a.version })} · ${relTime(a.createdAt)}`}
              macId={mac}
              artifactId={a.id}
              version={a.version}
              onPress={() => router.push({ pathname: '/artifact/[id]', params: { id: a.id, mac, project: id } })}
            />
          ))
        ) : (
          <Empty text={artifacts.error ?? t('No artifacts in this project yet.')} />
        )
      ) : null}

      <BottomSheet visible={menu} onClose={() => setMenu(false)} title={p?.name}>
        <SheetList
          items={[
            { id: 'new', label: t('New thread in this project'), disabledHint: locked ? t('running on {device}', { device: locked }) : undefined },
            { id: 'handoff', label: t('Transfer to another device'), subtitle: t('Take the working state and worktrees along'), disabledHint: locked ? t('running on {device}', { device: locked }) : undefined },
            { id: 'stop', label: t('Stop coordinator'), danger: true },
          ]}
          onSelect={(k) => {
            setMenu(false)
            if (k === 'new') router.push({ pathname: '/new-thread', params: { mac, project: id } })
            if (k === 'handoff') afterSheet(() => setHandoffSheet(true))
            if (k === 'stop') stop()
          }}
        />
      </BottomSheet>

      <BottomSheet visible={handoffSheet} onClose={() => setHandoffSheet(false)} title={t('Transfer where?')}>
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
                disabledHint: !d.online ? 'offline' : !d.leitstandRunning ? t('Alraune is not running there') : undefined,
              }))}
            onSelect={(deviceId) => void startHandoff(deviceId)}
          />
        )}
      </BottomSheet>
    </Screen>
  )
}
