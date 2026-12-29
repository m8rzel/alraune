// Device detail (Device.dc.html): CPU/memory, running threads with stop, live output, controls.
// Projects are transferred between Macs in the project menu, not here.
import { useState } from 'react'
import { Text, View } from 'react-native'
import { router, useLocalSearchParams } from 'expo-router'
import { CirclePlus, OctagonX, Square } from 'lucide-react-native'
import { INBOX_PROJECT_ID, type Project, type RemoteStatus, type ThreadDetail } from '@/api/contract'
import { ProjectIcon } from '@/components/ProjectIcon'
import { Header, Screen } from '@/components/Screen'
import { Bar, Button, Card, Empty, Group, HarnessBadge, IconButton, IconTile, Label, Notice, Row, SectionHeader, Txt } from '@/components/ui'
import { needsYou, relTime } from '@/lib/format'
import { useAction } from '@/lib/useAction'
import { useMacData, useMacEvents } from '@/state/data'
import { useRemote } from '@/state/remote'
import { fonts, term, useTheme } from '@/theme'
import { t } from '@/i18n'

const TAIL = 1400

export default function DeviceScreen() {
  const { c } = useTheme()
  const { mac } = useLocalSearchParams<{ mac: string }>()
  const { conn } = useRemote()
  const cn = conn(mac)
  const tp = cn?.transport
  const act = useAction()

  const status = useMacData<RemoteStatus>(mac, 'status', (tr) => tr.call('remote.status'), (e) => e.type === 'thread.updated')
  const projects = useMacData<Project[]>(mac, 'projects', (tr) => tr.call('projects.list'), (e) => e.type === 'projects.changed')
  const s = status.data
  // The Mac also reports finished threads (review) as active; they are not running and do not wait for you
  const active = (s?.activeThreads ?? []).filter((th) => th.status !== 'review')
  const liveThread = active.find((x) => x.status === 'running')

  // Live output: last message of the running thread, then increments from message.delta
  const liveDetail = useMacData<ThreadDetail | null>(mac, `live:${liveThread?.id ?? ''}`, (tr) => (liveThread ? tr.call('threads.get', liveThread.id) : Promise.resolve(null)), () => false)
  const [live, setLive] = useState('')
  const [liveSource, setLiveSource] = useState(liveDetail.data)
  if (liveDetail.data !== liveSource) {
    setLiveSource(liveDetail.data)
    const last = [...(liveDetail.data?.messages ?? [])].reverse().find((m) => m.role !== 'user')
    setLive(last ? last.content.slice(-TAIL) : '')
  }
  useMacEvents(mac, (e) => {
    if (e.type === 'message.delta' && liveThread && e.threadId === liveThread.id) setLive((prev) => (prev + e.text).slice(-TAIL))
  })

  // A chat without a project shows its harness, as in the lists
  const iconOf = (th: { projectId: string; harness: string }) => {
    const p = projects.data?.find((x) => x.id === th.projectId)
    return p && p.id !== INBOX_PROJECT_ID ? <ProjectIcon macId={mac} id={p.id} name={p.name} color={p.color} size={28} /> : <HarnessBadge harness={th.harness} />
  }
  const projectName = (id: string) => projects.data?.find((p) => p.id === id)?.name ?? ''
  const stopOne = (id: string) => tp && void act(() => tp.call('threads.stop', id), { confirm: t('Stop thread') })
  const stopAll = () => {
    const running = active.filter((x) => x.status === 'running' || x.status === 'queued')
    if (!tp || !running.length) return
    void act(() => Promise.all(running.map((x) => tp.call('threads.stop', x.id))), { confirm: t('Stop all {count} runs', { count: running.length }) })
  }

  const memPct = s && s.memTotalGb > 0 ? s.memUsedGb / s.memTotalGb : 0

  return (
    <Screen
      gap={16}
      header={
        <Header
          nav="back"
          onNav={() => (router.canGoBack() ? router.back() : router.replace('/devices'))}
          title={cn?.mac.name ?? t('Device')}
          subtitle={cn?.state === 'online' ? `online${s ? ` · Alraune ${s.appVersion}` : ''}` : cn?.state === 'connecting' ? t('connecting …') : t('unreachable')}
          onNew={() => router.push({ pathname: '/new-thread', params: { mac } })}
        />
      }
    >
      {!cn ? <Notice tone="error" text={t('This Mac has not been added.')} /> : null}
      {cn?.state === 'offline' ? <Notice tone="error" text={cn.error ?? t('Mac unreachable.')} /> : null}

      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Card style={{ flex: 1, padding: 12, gap: 8 }}>
          <View style={{ flexDirection: 'row' }}>
            <Txt size={12.5} color={c.muted} style={{ flex: 1 }}>
              CPU
            </Txt>
            <Text style={{ fontFamily: fonts.mono, fontSize: 12.5, color: c.ink }}>{s?.cpuPercent != null ? `${Math.round(s.cpuPercent)} %` : '–'}</Text>
          </View>
          <Bar value={(s?.cpuPercent ?? 0) / 100} />
        </Card>
        <Card style={{ flex: 1, padding: 12, gap: 8 }}>
          <View style={{ flexDirection: 'row' }}>
            <Txt size={12.5} color={c.muted} style={{ flex: 1 }}>
              {t('Memory')}
            </Txt>
            <Text style={{ fontFamily: fonts.mono, fontSize: 12.5, color: c.ink }}>{s ? `${Math.round(s.memUsedGb)} / ${Math.round(s.memTotalGb)} GB` : '–'}</Text>
          </View>
          <Bar value={memPct} />
        </Card>
      </View>

      <View style={{ gap: 8 }}>
        <Label>{t('Running here')}</Label>
        {active.length ? (
          <Group>
            {active.map((th, i) => (
              <Row
                key={th.id}
                first={i === 0}
                left={iconOf(th)}
                title={th.title}
                subtitle={[projectName(th.projectId), needsYou(th.status) ? (th.stepText ?? t('waiting for you')) : relTime(th.createdAt)].filter(Boolean).join(' · ')}
                onPress={() => router.push({ pathname: '/thread/[id]', params: { id: th.id, mac } })}
                right={
                  needsYou(th.status) ? (
                    <Button title={t('Review')} variant="sec" height={36} onPress={() => router.push({ pathname: '/thread/[id]', params: { id: th.id, mac } })} />
                  ) : th.status === 'running' || th.status === 'queued' ? (
                    <IconButton filled size={36} label={t('Stop {title}', { title: th.title })} onPress={() => stopOne(th.id)} icon={<Square size={14} color={c.ink} fill={c.ink} strokeWidth={1.8} />} />
                  ) : null
                }
              />
            ))}
          </Group>
        ) : (
          <Empty text={status.loading ? t('Loading …') : t('Nothing is running on this Mac right now.')} />
        )}
      </View>

      {liveThread ? (
        <View style={{ gap: 8 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            <Label style={{ flex: 1 }}>{t('Live output')}</Label>
            <Txt size={12} color={c.muted} lines={1} style={{ maxWidth: '60%' }}>
              {liveThread.title}
            </Txt>
          </View>
          <View style={{ backgroundColor: term.bg, borderRadius: 14, paddingVertical: 12, paddingHorizontal: 14 }}>
            <Text style={{ fontFamily: fonts.mono, fontSize: 12, lineHeight: 19, color: term.text }} selectable>
              {live.trim() || t('Waiting for output …')}
              <Text style={{ color: term.prompt }}> ▍</Text>
            </Text>
          </View>
        </View>
      ) : null}

      <View style={{ gap: 8 }}>
        <SectionHeader title={t('Control')} />
        <Group>
          <Row
            first
            left={
              <IconTile color={c.accent}>
                <CirclePlus size={17} color="#ffffff" strokeWidth={1.8} />
              </IconTile>
            }
            title={t('Start a new thread here')}
            chevron
            onPress={() => router.push({ pathname: '/new-thread', params: { mac } })}
          />
          <Row
            left={
              <IconTile color={c.danger}>
                <OctagonX size={17} color="#ffffff" strokeWidth={1.8} />
              </IconTile>
            }
            title={t('Stop all runs')}
            danger
            onPress={active.some((x) => x.status === 'running' || x.status === 'queued') ? stopAll : undefined}
          />
        </Group>
      </View>
    </Screen>
  )
}
