// Gerätedetail (Device.dc.html): CPU/Speicher, laufende Threads mit Stoppen, Live-Ausgabe, Steuern.
import { useState } from 'react'
import { Text, View } from 'react-native'
import { router, useLocalSearchParams } from 'expo-router'
import { ArrowDownToLine, ChevronLeft, CirclePlus, OctagonX, Square, SquareTerminal } from 'lucide-react-native'
import type { Project, RemoteStatus, ThreadDetail } from '@/api/contract'
import { Screen, TopBar } from '@/components/Screen'
import { Bar, Button, Card, Dot, Empty, Group, HarnessBadge, IconButton, IconTile, Label, Notice, Row, SectionHeader, Txt } from '@/components/ui'
import { needsYou, relTime } from '@/lib/format'
import { useAction } from '@/lib/useAction'
import { useMacData, useMacEvents } from '@/state/data'
import { useRemote } from '@/state/remote'
import { fonts, term, useTheme } from '@/theme'

const TAIL = 1400

export default function DeviceScreen() {
  const { c } = useTheme()
  const { mac } = useLocalSearchParams<{ mac: string }>()
  const { conn } = useRemote()
  const cn = conn(mac)
  const t = cn?.transport
  const act = useAction()

  const status = useMacData<RemoteStatus>(mac, 'status', (tr) => tr.call('remote.status'), (e) => e.type === 'thread.updated')
  const projects = useMacData<Project[]>(mac, 'projects', (tr) => tr.call('projects.list'), (e) => e.type === 'projects.changed')
  const s = status.data
  const active = s?.activeThreads ?? []
  const liveThread = active.find((x) => x.status === 'running')

  // Live-Ausgabe: letzte Nachricht des laufenden Threads, danach Zuwachs aus message.delta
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

  const projectName = (id: string) => projects.data?.find((p) => p.id === id)?.name ?? ''
  const stopOne = (id: string) => t && void act(() => t.call('threads.stop', id), { confirm: 'Thread stoppen' })
  const stopAll = () => {
    const running = active.filter((x) => x.status === 'running' || x.status === 'queued')
    if (!t || !running.length) return
    void act(() => Promise.all(running.map((x) => t.call('threads.stop', x.id))), { confirm: `Alle ${running.length} Läufe stoppen` })
  }

  const memPct = s && s.memTotalGb > 0 ? s.memUsedGb / s.memTotalGb : 0

  return (
    <Screen
      gap={16}
      top={
        <TopBar
          left={<IconButton label="Zurück" onPress={() => (router.canGoBack() ? router.back() : router.replace('/devices'))} icon={<ChevronLeft size={24} color={c.ink} strokeWidth={1.8} />} />}
          title={cn?.mac.name ?? 'Gerät'}
          subtitle={
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
              <Dot kind={cn?.state === 'online' ? 'run' : cn?.state === 'connecting' ? 'wait' : 'err'} size={7} />
              <Txt size={12} color={c.muted}>
                {cn?.state === 'online' ? `online${s ? ` · Alraune ${s.appVersion}` : ''}` : cn?.state === 'connecting' ? 'verbinde …' : 'nicht erreichbar'}
              </Txt>
            </View>
          }
        />
      }
    >
      {!cn ? <Notice tone="error" text="Dieser Mac ist nicht eingetragen." /> : null}
      {cn?.state === 'offline' ? <Notice tone="error" text={cn.error ?? 'Mac nicht erreichbar.'} /> : null}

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
              Speicher
            </Txt>
            <Text style={{ fontFamily: fonts.mono, fontSize: 12.5, color: c.ink }}>{s ? `${Math.round(s.memUsedGb)} / ${Math.round(s.memTotalGb)} GB` : '–'}</Text>
          </View>
          <Bar value={memPct} />
        </Card>
      </View>

      <View style={{ gap: 8 }}>
        <Label>Läuft hier</Label>
        {active.length ? (
          <Group>
            {active.map((th, i) => (
              <Row
                key={th.id}
                first={i === 0}
                left={<HarnessBadge harness={th.harness} />}
                title={th.title}
                subtitle={[projectName(th.projectId), needsYou(th.status) ? (th.stepText ?? 'wartet auf dich') : relTime(th.createdAt)].filter(Boolean).join(' · ')}
                onPress={() => router.push({ pathname: '/thread/[id]', params: { id: th.id, mac } })}
                right={
                  needsYou(th.status) ? (
                    <Button title="Prüfen" variant="sec" height={36} onPress={() => router.push({ pathname: '/thread/[id]', params: { id: th.id, mac } })} />
                  ) : th.status === 'running' || th.status === 'queued' ? (
                    <IconButton filled size={36} label={`${th.title} stoppen`} onPress={() => stopOne(th.id)} icon={<Square size={14} color={c.ink} fill={c.ink} strokeWidth={1.8} />} />
                  ) : null
                }
              />
            ))}
          </Group>
        ) : (
          <Empty text={status.loading ? 'Lade …' : 'Auf diesem Mac läuft gerade nichts.'} />
        )}
      </View>

      {liveThread ? (
        <View style={{ gap: 8 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            <Label style={{ flex: 1 }}>Live-Ausgabe</Label>
            <Txt size={12} color={c.muted} lines={1} style={{ maxWidth: '60%' }}>
              {liveThread.title}
            </Txt>
          </View>
          <View style={{ backgroundColor: term.bg, borderRadius: 14, paddingVertical: 12, paddingHorizontal: 14 }}>
            <Text style={{ fontFamily: fonts.mono, fontSize: 12, lineHeight: 19, color: term.text }} selectable>
              {live.trim() || 'Warte auf Ausgabe …'}
              <Text style={{ color: term.prompt }}> ▍</Text>
            </Text>
          </View>
        </View>
      ) : null}

      <View style={{ gap: 8 }}>
        <SectionHeader title="Steuern" />
        <Group>
          <Row
            first
            left={
              <IconTile color={c.accent}>
                <CirclePlus size={17} color="#ffffff" strokeWidth={1.8} />
              </IconTile>
            }
            title="Neuen Thread hier starten"
            chevron
            onPress={() => router.push({ pathname: '/new-thread', params: { mac } })}
          />
          <Row
            left={
              <IconTile color="#5f5f67">
                <ArrowDownToLine size={17} color="#ffffff" strokeWidth={1.8} />
              </IconTile>
            }
            title="Thread hierher holen"
            disabledHint="kommt später – Projekte überträgst du im Projekt-Menü"
          />
          <Row
            left={
              <IconTile color="#5f5f67">
                <SquareTerminal size={17} color="#ffffff" strokeWidth={1.8} />
              </IconTile>
            }
            title="Terminal öffnen"
            disabledHint="kommt später"
          />
          <Row
            left={
              <IconTile color={c.danger}>
                <OctagonX size={17} color="#ffffff" strokeWidth={1.8} />
              </IconTile>
            }
            title="Alle Läufe stoppen"
            danger
            onPress={active.some((x) => x.status === 'running' || x.status === 'queued') ? stopAll : undefined}
          />
        </Group>
      </View>
    </Screen>
  )
}
