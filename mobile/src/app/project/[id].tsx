// Project + coordinator (header in the Claude style): chat with decision cards and input to the coordinator.
// The list button at the top right opens the project's threads and artifacts (blue dot = something new there);
// "+" attaches photos and files and offers a new thread or a transfer.
import { useEffect, useRef, useState } from 'react'
import { View, type ScrollViewInstance } from 'react-native'
import { router, useIsFocused, useLocalSearchParams } from 'expo-router'
import type { Artifact, CoordinatorChoice, Decision, Device, Message, Project, RunaOverview, Thread } from '@/api/contract'
import { ListTodo } from 'lucide-react-native'
import { Composer } from '@/components/Composer'
import { engineLong, engineShort } from '@/components/EngineSheet'
import { CoordinatorEngineSheet } from '@/components/ThreadSheets'
import { SafeBoundary } from '@/components/SafeBoundary'
import { needsYou } from '@/lib/format'
import { MessageList } from '@/components/Messages'
import { ProjectIcon } from '@/components/ProjectIcon'
import { RunaAvatar } from '@/components/runa/RunaFigure'
import { FloatButton, Header, Screen } from '@/components/Screen'
import { BottomSheet, SheetList } from '@/components/Sheet'
import { Bar, Button, Dot, Empty, Loading, Notice, Txt } from '@/components/ui'
import { afterSheet } from '@/lib/afterSheet'
import { useAction } from '@/lib/useAction'
import { macIdByName } from '@/state/aggregate'
import { useMacData, useMacEvents } from '@/state/data'
import { useLiveMessages } from '@/state/live'
import { useRemote } from '@/state/remote'
import { useSidebar } from '@/state/sidebar'
import { latestUnread } from '@/lib/sidebarOrder'
import { useTheme } from '@/theme'
import { t, tn } from '@/i18n'

export default function ProjectScreen() {
  const { c } = useTheme()
  const { id, mac } = useLocalSearchParams<{ id: string; mac: string }>()
  const { conn, conns } = useRemote()
  const cn = conn(mac)
  const tp = cn?.transport
  const act = useAction()
  const [busy, setBusy] = useState(false)
  const [menu, setMenu] = useState(false)
  const [quote, setQuote] = useState<{ text: string; seq: number } | null>(null)
  const [handoffSheet, setHandoffSheet] = useState(false)
  const [engineSheet, setEngineSheet] = useState(false)
  const [handoff, setHandoff] = useState<{ phase: string; percent: number } | null>(null)
  const scrollRef = useRef<ScrollViewInstance>(null)

  const project = useMacData<Project | undefined>(mac, `project:${id}`, async (tr) => (await tr.call('projects.list')).find((p) => p.id === id), (e) => e.type === 'projects.changed' || (e.type === 'project.updated' && e.projectId === id))
  const chat = useMacData<Message[]>(mac, `chat:${id}`, (tr) => tr.call('chat.list', id), (e) => e.type === 'chat.changed' && e.projectId === id)
  const threads = useMacData<Thread[]>(mac, `threads:${id}`, (tr) => tr.call('threads.list', id), (e) => e.type === 'thread.updated' && e.projectId === id)
  const decisions = useMacData<Decision[]>(mac, `decisions:${id}`, (tr) => tr.call('decisions.list', id), (e) => e.type === 'decision.updated' && e.projectId === id)
  const artifacts = useMacData<Artifact[]>(mac, `artifacts:${id}`, (tr) => tr.call('artifacts.list', id), (e) => e.type === 'chat.changed' && e.projectId === id)
  const devices = useMacData<Device[]>(mac, `devices:${handoffSheet}`, (tr) => (handoffSheet ? tr.call('devices.list') : Promise.resolve([])), (e) => e.type === 'devices.updated')
  // Older Macs do not know Runa: then her button and the buttons in her messages are missing
  const runa = useMacData<RunaOverview | null>(mac, `runa:${id}`, (tr) => tr.call('runa.overview').catch(() => null), (e) => e.type === 'runa.updated').data ?? null
  // Harness and model of the coordinator; Macs that do not tell them have no button for it
  const engine = useMacData<(CoordinatorChoice & { inherited: boolean }) | null>(
    mac,
    `coordinator:${id}`,
    (tr) => tr.call('coordinator.effective', id).catch(() => null),
    (e) => e.type === 'projects.changed' || (e.type === 'project.updated' && e.projectId === id)
  )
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
  // Its dot in the sidebar goes out, what is unread in the threads stays unread
  const { markSeen } = useSidebar()
  const unreadAt = latestUnread(list)
  // Pages below another one stay mounted: only what is really on the screen counts
  const focused = useIsFocused()
  useEffect(() => {
    if (unreadAt && focused) markSeen(mac, id, unreadAt)
  }, [unreadAt, focused, mac, id, markSeen])
  // Punkt am Listen-Knopf wie am Mac: bernstein, wenn ein Thread auf dich wartet, sonst blau bei Neuem
  const waiting = list.some((th) => needsYou(th.status))
  const fresh = waiting || list.some((th) => th.unread)
  const openThreads = () => router.push({ pathname: '/project-threads', params: { id, mac } })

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
      onContentSizeChange={() => scrollRef.current?.scrollToEnd({ animated: false })}
      gap={16}
      header={
        <Header
          nav="back"
          title={p?.name ?? t('Project')}
          icon={p ? <ProjectIcon macId={mac} id={id} name={p.name} color={p.color} size={20} /> : null}
          subtitle={`${t('Coordinator')} · ${tn(list.length, '{count} thread', '{count} threads')}${deviceName ? ` · ${deviceName}` : ''}`}
          right={
            <View style={{ flexDirection: 'row', gap: 8 }}>
              {runa ? <FloatButton icon={<RunaAvatar size={30} />} label={runa.mandates.some((m) => m.projectId === id && m.status === 'waiting') ? t('Runa needs you') : 'Runa'} onPress={() => router.push({ pathname: '/runa-project', params: { id, mac } })} /> : null}
              <FloatButton icon={<ListTodo size={20} color={c.ink} strokeWidth={1.9} />} label={fresh ? t('Show threads, something new') : t('Show threads')} onPress={openThreads} />
              {fresh ? <View pointerEvents="none" style={{ position: 'absolute', top: 7, right: 7, width: 9, height: 9, borderRadius: 5, backgroundColor: waiting ? c.wait : c.accent, borderWidth: 1.5, borderColor: c.bg }} /> : null}
            </View>
          }
        />
      }
      footer={
          <Composer
            placeholder={t('Write to the coordinator …')}
            context={[p?.name, deviceName].filter(Boolean).join(' · ') || null}
            attach={tp ? { key: `${mac}:${id}`, transport: tp, projectId: id } : null}
            engine={engine.data ? { harness: engine.data.harness, label: engineShort(engine.data, ''), full: engineLong(engine.data, ''), onPress: () => setEngineSheet(true) } : null}
            plusTitle={p?.name}
            plusActions={[
              { id: 'new', label: t('New thread in this project'), disabledHint: locked ? t('running on {device}', { device: locked }) : undefined },
              { id: 'handoff', label: t('Transfer to another device'), subtitle: t('Take the working state and worktrees along'), disabledHint: locked ? t('running on {device}', { device: locked }) : undefined },
              { id: 'more', label: t('More') },
            ]}
            onPlusAction={(k) => {
              if (k === 'new') router.push({ pathname: '/new-thread', params: { mac, project: id } })
              if (k === 'handoff') afterSheet(() => setHandoffSheet(true))
              if (k === 'more') afterSheet(() => setMenu(true))
            }}
            onSend={send}
            draftKey={`${mac}:project:${id}`}
            insert={quote}
            busy={busy}
            onStop={stop}
            lockedText={locked ? t('Running on {device} – read-only here.', { device: locked }) : !cn ? t('Mac not added.') : null}
            lockedAction={
              lockedMac ? <Button title={t('Go to {device}', { device: locked })} height={36} variant="sec" onPress={() => router.replace({ pathname: '/project/[id]', params: { id, mac: lockedMac } })} /> : null
            }
          />
      }
    >
      {cn?.state === 'offline' ? <Notice tone="error" text={cn.error ?? t('Mac unreachable.')} /> : null}
      {chat.error && !chat.data ? <Notice tone="error" text={chat.error} action={t('Retry')} onAction={() => void chat.reload()} /> : null}
      {handoff ? (
        <View style={{ gap: 6, padding: 12, borderRadius: 12, backgroundColor: c.accentSoft }}>
          <Txt size={13} color={c.link}>{t('Transfer: {phase} · {percent} %', { phase: handoff.phase, percent: handoff.percent })}</Txt>
          <Bar value={handoff.percent / 100} />
        </View>
      ) : null}

      {chat.loading && !chat.data ? (
        <Loading />
      ) : messages.length ? (
        <SafeBoundary where="project-messages">
          <MessageList
            messages={messages}
            macId={mac}
            threads={list}
            decisions={decisions.data}
            artifacts={artifacts.data}
            transport={tp}
            locked={!!locked}
            runa={runa}
            onDecided={() => void decisions.reload()}
            onReply={(text) => setQuote((q) => ({ text, seq: (q?.seq ?? 0) + 1 }))}
          />
        </SafeBoundary>
      ) : (
        <Empty text={t('No messages yet. Tell the coordinator what needs to get done.')} />
      )}
      {busy ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Dot kind="busy" />
          <Txt size={13} color={c.muted}>
            {t('Coordinator is working …')}
          </Txt>
        </View>
      ) : null}

      {runa?.busy.includes(id) ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <RunaAvatar size={24} />
          <Txt size={13} color={c.muted}>
            {t('Runa is having a look …')}
          </Txt>
        </View>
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

      {engine.data ? <CoordinatorEngineSheet visible={engineSheet} onClose={() => setEngineSheet(false)} macId={mac} projectId={id} value={engine.data} onDone={() => void engine.reload()} /> : null}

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
