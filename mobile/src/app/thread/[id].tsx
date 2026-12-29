// Thread in the style of the Claude iOS app: small title with project · Mac, history as running text and bubbles, input at the bottom.
// Mac, branch, status and model as well as stop and "Mark as read" are in the "…" sheet. Stop with Face ID.
// "+" attaches photos and files; harness and model are a button next to it (another harness takes over with the next message); moving is available in "+" and "…".
import { useEffect, useRef, useState } from 'react'
import { View, type ScrollViewInstance } from 'react-native'
import { router, useLocalSearchParams } from 'expo-router'
import { Check, CirclePause, Play, Smartphone } from 'lucide-react-native'
import { INBOX_LABEL, INBOX_PROJECT_ID, THREAD_STATUS_LABELS, type Artifact, type Project, type ThreadDetail } from '@/api/contract'
import { Composer } from '@/components/Composer'
import { MessageList } from '@/components/Messages'
import { ProjectIcon } from '@/components/ProjectIcon'
import { SafeBoundary } from '@/components/SafeBoundary'
import { engineLong, engineShort } from '@/components/EngineSheet'
import { MoveSheet, ThreadEngineSheet, type PendingSwitch } from '@/components/ThreadSheets'
import { Header, Screen } from '@/components/Screen'
import { BottomSheet, SheetInfo, SheetList } from '@/components/Sheet'
import { Button, Dot, Loading, Notice, Txt } from '@/components/ui'
import { afterSheet } from '@/lib/afterSheet'
import { harnessMeta } from '@/lib/format'
import { plainStepText } from '@/lib/steps'
import { useAction } from '@/lib/useAction'
import { useDeleteThread } from '@/lib/useDeleteThread'
import { useMacData } from '@/state/data'
import { useLiveMessages } from '@/state/live'
import { useSimulator } from '@/state/simulator'
import { useRemote } from '@/state/remote'
import { useTheme } from '@/theme'
import { t } from '@/i18n'

export default function ThreadScreen() {
  const { c } = useTheme()
  const { id, mac } = useLocalSearchParams<{ id: string; mac: string }>()
  const { conn, demo } = useRemote()
  const cn = conn(mac)
  const tp = cn?.transport
  const act = useAction()
  const deleteThread = useDeleteThread()
  const scrollRef = useRef<ScrollViewInstance>(null)
  const [sheet, setSheet] = useState(false)
  const [quote, setQuote] = useState<{ text: string; seq: number } | null>(null)
  const [engineSheet, setEngineSheet] = useState(false)
  const [switchTo, setSwitchTo] = useState<PendingSwitch | null>(null)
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
  // 'Ohne Projekt' is not in projects.list
  const projectLabel = th?.projectId === INBOX_PROJECT_ID ? t(INBOX_LABEL) : project?.name
  const artifacts = useMacData<Artifact[]>(mac, `artifacts:${th?.projectId ?? ''}`, (tr) => (th?.projectId ? tr.call('artifacts.list', th.projectId) : Promise.resolve([])), (e) => e.type === 'message.created' && e.projectId === th?.projectId)
  const messages = useLiveMessages(mac, th?.projectId, id, detail.data?.messages, () => void detail.reload())

  // Simulator of the Mac: button when this thread uses a device or could open one; older Macs do not know it
  const sim = useSimulator(mac, id).data
  const simReady = !!sim && (!!sim.session || !!sim.opening || sim.devices.some((d) => !d.blocked))
  const openSimulator = () => router.push({ pathname: '/simulator/[id]', params: { id, mac } })

  // Mark as read on opening
  const unread = !!th?.unread
  useEffect(() => {
    if (unread && tp) void tp.call('threads.markRead', id).catch(() => {})
  }, [unread, tp, id])

  const checklist = detail.data?.checklist ?? []
  const done = checklist.filter((x) => x.state === 'done').length
  const running = th?.status === 'running' || th?.status === 'queued'
  // Progress in plain words: a readable step text, otherwise the current checklist item
  const step = plainStepText(th?.stepText) ?? checklist.find((x) => x.state === 'doing')?.text
  const locked = project?.lockedByDevice ?? null

  // Chosen for the next message; settled as soon as the thread runs with it
  const pending = switchTo && th && switchTo.harness !== th.harness ? switchTo : null
  const send = async (text: string) => {
    if (!tp) return false
    const ok = await act(() => (pending ? tp.call('threads.send', id, text, { harness: pending.harness, switchMode: pending.mode }) : tp.call('threads.send', id, text)))
    if (ok) setSwitchTo(null)
    return ok
  }
  const stop = () => tp && void act(() => tp.call('threads.stop', id), { confirm: t('Stop thread') })
  // As on the desktop: a stopped or failed thread continues where it was
  const resumable = !locked && (th?.status === 'stopped' || th?.status === 'failed')
  const [resuming, setResuming] = useState(false)
  const resume = async () => {
    if (!tp) return
    setResuming(true)
    if (await act(() => tp.call('threads.resume', id))) void detail.reload()
    setResuming(false)
  }
  const interrupted = resumable && messages.at(-1)?.meta.interrupted === true
  const markRead = () => tp && void act(() => tp.call('threads.markRead', id)).then((ok) => ok && void detail.reload())

  const model = th ? engineLong(th, '') : ''
  // Only worth a row when the harness has several accounts; asked on opening, it can change on the Mac
  const account = useMacData<string | null>(
    mac,
    `account:${id}:${th?.harness ?? ''}:${sheet}`,
    async (tr) => {
      if (!sheet || !th) return null
      const [list, used] = await Promise.all([tr.call('harness.list'), tr.call('accounts.thread', id).catch((): Awaited<ReturnType<typeof tr.call<'accounts.thread'>>> => ({}))])
      const own = list.find((h) => h.id === th.harness)?.accounts ?? []
      const wanted = used[th.harness]?.accountId
      return own.length > 1 ? ((own.find((x) => x.id === wanted) ?? own.find((x) => x.isDefault))?.label ?? null) : null
    },
    () => false
  ).data
  const where = [projectLabel, cn?.mac.name, demo ? 'Demo' : null].filter(Boolean).join(' · ')

  // Shared actions for "+" and "…"; only open the second sheet once the first one is closed
  const threadActions = [
    { id: 'model', label: t('Change harness and model'), subtitle: model || null, disabledHint: th ? undefined : t('loading …') },
    { id: 'move', label: t('Move to another project'), subtitle: projectLabel ?? null, disabledHint: locked ? t('running on {device}', { device: locked }) : undefined },
  ]
  const runThreadAction = (k: string) => {
    if (k === 'model') afterSheet(() => setEngineSheet(true))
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
          icon={project ? <ProjectIcon macId={mac} id={project.id} name={project.name} color={project.color} size={20} /> : null}
          subtitle={where}
          onNew={() => router.push({ pathname: '/new-thread', params: { mac, ...(project ? { project: project.id } : {}) } })}
          tools={simReady ? [{ label: sim?.session ? t('Simulator {device}', { device: sim.session.name }) : t('Simulator'), onPress: openSimulator, icon: <Smartphone size={18} color={sim?.session ? c.accent : c.ink} strokeWidth={1.9} /> }] : []}
          onMore={() => setSheet(true)}
        />
      }
      footer={
        <Composer
          placeholder={t('Reply …')}
          context={pending ? t('Your next message goes to {harness}', { harness: harnessMeta(pending.harness).label }) : th ? [projectLabel, cn?.mac.name].filter(Boolean).join(' · ') : null}
          engine={th ? { harness: (pending ?? th).harness, label: engineShort(pending ?? th, ''), full: engineLong(pending ?? th, ''), onPress: () => setEngineSheet(true) } : null}
          attach={tp && th ? { key: `${mac}:${th.projectId}`, transport: tp, projectId: th.projectId } : null}
          plusTitle={th?.title ?? 'Thread'}
          plusActions={threadActions}
          onPlusAction={runThreadAction}
          onSend={send}
          draftKey={`${mac}:thread:${id}`}
          insert={quote}
          busy={running}
          onStop={stop}
          lockedText={locked ? t('Running on {device} – read-only here.', { device: locked }) : null}
        />
      }
    >
      {cn?.state === 'offline' ? <Notice tone="error" text={cn.error ?? t('Mac unreachable.')} /> : null}
      {detail.error && !detail.data ? <Notice tone="error" text={detail.error} action={t('Retry')} onAction={() => void detail.reload()} /> : null}
      {detail.loading && !detail.data ? <Loading /> : null}

      {checklist.length ? (
        <View style={{ gap: 8, paddingLeft: 12, borderLeftWidth: 2, borderLeftColor: c.line2 }}>
          <Txt size={12.5} color={c.muted}>{t('Progress · {done} of {total}', { done, total: checklist.length })}</Txt>
          {checklist.map((item) => (
            <View key={item.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <View style={{ width: 16, alignItems: 'center' }}>
                {item.state === 'done' ? (
                  <Check size={15} color={c.ok} strokeWidth={2} />
                ) : item.state === 'doing' ? (
                  running ? <Dot kind="busy" size={7} /> : <CirclePause size={15} color={c.muted} strokeWidth={2} />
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

      {th ? (
        <SafeBoundary where="thread-messages">
          <MessageList
            messages={messages}
            macId={mac}
            decisions={detail.data?.decisions}
            artifacts={artifacts.data}
            transport={tp}
            locked={!!locked}
            onDecided={() => void detail.reload()}
            onReply={(text) => setQuote((q) => ({ text, seq: (q?.seq ?? 0) + 1 }))}
          />
        </SafeBoundary>
      ) : null}

      {interrupted ? <Button title={t('Resume')} height={40} busy={resuming} icon={<Play size={16} color="#ffffff" strokeWidth={2} />} onPress={() => void resume()} style={{ alignSelf: 'flex-start' }} /> : null}

      {running ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Dot kind="busy" size={7} />
          <Txt size={13.5} color={c.muted} lines={1} style={{ flex: 1 }}>{step ? t('Working … {step}', { step }) : t('Working …')}</Txt>
        </View>
      ) : null}

      <BottomSheet visible={sheet} onClose={() => setSheet(false)} title={th?.title ?? 'Thread'}>
        <SheetInfo
          rows={[
            ...(cn
              ? [
                  {
                    label: 'Mac',
                    value: `${cn.mac.name}${cn.state === 'online' ? '' : cn.state === 'connecting' ? ` · ${t('connecting …')}` : ' · offline'}`,
                    onPress: () => {
                      setSheet(false)
                      router.push({ pathname: '/device/[mac]', params: { mac } })
                    },
                  },
                ]
              : []),
            ...(th?.branch ? [{ label: 'Branch', value: th.branch }] : []),
            ...(th ? [{ label: t('Status'), value: t(THREAD_STATUS_LABELS[th.status]) }] : []),
            ...(model ? [{ label: t('Model'), value: model }] : []),
            ...(account ? [{ label: t('Account'), value: account }] : []),
          ]}
        />
        <SheetList
          items={[
            { id: 'read', label: t('Mark as read'), disabledHint: th && !th.unread ? t('already read') : undefined },
            ...(project ? [{ id: 'project', label: t('Open project'), subtitle: project.name, left: <ProjectIcon macId={mac} id={project.id} name={project.name} color={project.color} size={24} /> }] : []),
            ...(resumable ? [{ id: 'resume', label: t('Resume') }] : []),
            ...threadActions,
            ...(sim?.available ? [{ id: 'sim', label: t('Simulator'), subtitle: sim.session?.name ?? null }] : []),
            { id: 'stop', label: t('Stop thread'), danger: true, disabledHint: running ? undefined : t('not running right now') },
            { id: 'delete', label: th?.projectId === INBOX_PROJECT_ID ? t('Delete chat') : t('Delete thread'), danger: true, disabledHint: locked ? t('running on {device}', { device: locked }) : undefined },
          ]}
          onSelect={(k) => {
            setSheet(false)
            if (k === 'read') markRead()
            if (k === 'project' && project) router.push({ pathname: '/project/[id]', params: { id: project.id, mac } })
            if (k === 'resume') void resume()
            if (k === 'sim') afterSheet(openSimulator)
            if (k === 'stop') stop()
            if (k === 'delete' && th && tp) afterSheet(() => void deleteThread(tp, th, () => router.back()))
            runThreadAction(k)
          }}
        />
      </BottomSheet>

      <ThreadEngineSheet visible={engineSheet} onClose={() => setEngineSheet(false)} macId={mac} thread={th} transport={tp} pending={pending} onPending={setSwitchTo} onDone={() => void detail.reload()} />
      <MoveSheet visible={moveSheet} onClose={() => setMoveSheet(false)} macId={mac} threadId={id} transport={tp} onMoved={() => void detail.reload()} />
    </Screen>
  )
}
