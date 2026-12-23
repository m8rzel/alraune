// Devices (Devices.dc.html, header in the Claude style): registered Macs with runs and load, more devices in the tailnet to add.
import { useState } from 'react'
import { Alert, View } from 'react-native'
import { router } from 'expo-router'
import { Laptop, Monitor, Plus, Server, Wifi } from 'lucide-react-native'
import type { Device, RemoteStatus } from '@/api/contract'
import { Header, Screen } from '@/components/Screen'
import { BottomSheet, SheetList } from '@/components/Sheet'
import { Button, Card, Display, Dot, IconTile, Tag, Txt } from '@/components/ui'
import { errorText } from '@/api/transport'
import { harnessMeta, needsYou, relAgo, threadDot } from '@/lib/format'
import { deviceMatches } from '@/state/aggregate'
import { useMacsData } from '@/state/data'
import { useRemote, type MacConn } from '@/state/remote'
import { useTheme } from '@/theme'
import { t, tn } from '@/i18n'

const deviceIcon = (name: string, os?: string | null) => (os === 'linux' ? Server : /book|air/i.test(name) ? Laptop : Monitor)

/** Is this tailnet device one of the registered Macs? */
const isKnown = (d: Device, conns: MacConn[]) => conns.some((c) => deviceMatches(d, c.mac))

/** What is really going on there: the Mac also reports finished threads (review) as active. */
const activeOf = (s: RemoteStatus | undefined) => (s?.activeThreads ?? []).filter((th) => th.status !== 'review')

export default function Devices() {
  const { c } = useTheme()
  const { conns, demo, addMac } = useRemote()
  const [adding, setAdding] = useState<string | null>(null)
  const [menu, setMenu] = useState(false)

  const status = useMacsData<RemoteStatus>('devices-status', (tp) => tp.call('remote.status'), (e) => e.type === 'thread.updated')
  const devices = useMacsData<Device[]>('devices-list', (tp) => tp.call('devices.list'), (e) => e.type === 'devices.updated')

  const st = (id: string) => status.results.find((r) => r.conn.mac.id === id)?.data
  const allActive = status.results.flatMap((r) => r.data?.activeThreads ?? [])
  const runningCount = status.results.reduce((n, r) => n + (r.data?.runningThreads ?? 0), 0)
  const waitingCount = allActive.filter((th) => needsYou(th.status)).length
  const offlineCount = conns.filter((x) => x.state === 'offline').length

  // More devices from devices.list of all Macs, without the ones already registered
  const others = new Map<string, Device>()
  for (const r of devices.results) for (const d of r.data ?? []) if (!isKnown(d, conns) && !others.has(d.id)) others.set(d.id, d)

  const refresh = async () => {
    await Promise.all(conns.filter((x) => x.state === 'online').map((x) => x.transport.call('devices.refresh').catch(() => null)))
    await Promise.all([status.reload(), devices.reload()])
  }

  const add = async (d: Device) => {
    if (demo) {
      Alert.alert(t('Demo mode'), t('Devices can’t be added in demo mode. Add a real Mac first.'))
      return
    }
    setAdding(d.id)
    try {
      await addMac(d.tailscaleIp ?? d.hostname)
    } catch (err) {
      Alert.alert(t('Add {name}', { name: d.name }), errorText(err))
    }
    setAdding(null)
  }

  const firstOnline = conns.find((x) => x.state === 'online' && x.latencyMs !== null)

  return (
    <Screen gap={12} header={<Header nav="menu" onMore={() => setMenu(true)} />}>
      <View style={{ paddingTop: 4, paddingBottom: 6, gap: 2 }}>
        <Display size={28}>{t('Devices')}</Display>
        <Txt size={13} color={c.muted}>
          {demo ? t('Demo mode · sample data') : tn(conns.length, '{count} Mac added', '{count} Macs added')}
        </Txt>
      </View>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        {[
          [runningCount, runningCount === 1 ? t('thread running') : t('threads running')],
          [waitingCount, t('waiting for you', undefined, 'plural')],
          [offlineCount, t('unreachable')],
        ].map(([n, l]) => (
          <Card key={String(l)} style={{ flex: 1, paddingVertical: 10, paddingHorizontal: 12 }}>
            <Display size={24}>{String(n)}</Display>
            <Txt size={12} color={c.muted}>
              {String(l)}
            </Txt>
          </Card>
        ))}
      </View>

      {conns.map((cn) => {
        const s = st(cn.mac.id)
        const Icon = deviceIcon(cn.mac.name)
        return (
          <Card key={cn.mac.id} onPress={() => router.push({ pathname: '/device/[mac]', params: { mac: cn.mac.id } })} label={t('Open {name}', { name: cn.mac.name })} style={{ gap: 10 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <IconTile color={c.ink}>
                <Icon size={17} color={c.bg} strokeWidth={1.8} />
              </IconTile>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Txt weight="semibold" lines={1}>
                  {cn.mac.name}
                </Txt>
                <Txt size={12.5} color={c.muted} lines={1}>
                  {[s?.platform, cn.mac.address].filter(Boolean).join(' · ')}
                </Txt>
              </View>
              {cn.state === 'online' ? (
                <Tag variant="ok" dot>
                  {t('Alraune running')}
                </Tag>
              ) : cn.state === 'connecting' ? (
                <Tag>{t('connecting …')}</Tag>
              ) : (
                <Tag variant="danger">{t('unreachable')}</Tag>
              )}
            </View>
            {cn.state === 'offline' && cn.error ? (
              <Txt size={12.5} color={c.muted} style={{ paddingLeft: 42 }}>
                {cn.error}
              </Txt>
            ) : null}
            {activeOf(s).length ? (
              <View style={{ gap: 6, paddingLeft: 42 }}>
                {activeOf(s).slice(0, 4).map((th) => (
                  <View key={th.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <Dot kind={threadDot(th)} />
                    <Txt size={13.5} lines={1} style={{ flex: 1 }}>
                      {th.title}
                    </Txt>
                    <Txt size={12} color={c.muted}>
                      {needsYou(th.status) ? t('waiting for you') : harnessMeta(th.harness).label}
                    </Txt>
                  </View>
                ))}
              </View>
            ) : null}
            {s ? (
              <View style={{ flexDirection: 'row', gap: 14, paddingLeft: 42 }}>
                {s.cpuPercent !== null ? (
                  <Txt size={12} color={c.muted}>
                    {`CPU ${Math.round(s.cpuPercent)} %`}
                  </Txt>
                ) : null}
                <Txt size={12} color={c.muted}>
                  {`RAM ${Math.round(s.memUsedGb)} / ${Math.round(s.memTotalGb)} GB`}
                </Txt>
                <Txt size={12} color={c.muted}>
                  {`Alraune ${s.appVersion}`}
                </Txt>
              </View>
            ) : null}
          </Card>
        )
      })}

      {[...others.values()].map((d) => {
        const Icon = deviceIcon(d.name, d.os)
        const canAdd = d.online && d.leitstandRunning
        return (
          <Card key={d.id} tone="dashed" style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <IconTile color={c.raised2}>
              <Icon size={17} color={c.muted} strokeWidth={1.8} />
            </IconTile>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Txt weight="semibold" lines={1}>
                {d.name}
              </Txt>
              <Txt size={12.5} color={c.muted} lines={1}>
                {!d.online ? t('offline · last seen {time}', { time: relAgo(d.lastSeen) }) : d.leitstandRunning ? t('Alraune running · not added yet') : t('online · without Alraune')}
              </Txt>
            </View>
            {canAdd ? <Button title={t('Add')} variant="ghost" height={36} busy={adding === d.id} onPress={() => void add(d)} /> : null}
          </Card>
        )
      })}

      <Button title={t('Add Mac by address')} variant="sec" icon={<Plus size={18} color={c.ink} strokeWidth={1.8} />} onPress={() => router.push('/add-mac')} />

      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 4, paddingVertical: 4 }}>
        <Wifi size={16} color={c.muted} strokeWidth={1.8} />
        <Txt size={12.5} color={c.muted} style={{ flex: 1 }}>
          {demo
            ? t('Demo mode – no real connection.')
            : firstOnline
              ? t('Connected via Tailscale · {route}, {ms} ms to {mac}', { route: firstOnline.via === 'tailnet' ? t('direct') : 'Sync', ms: firstOnline.latencyMs, mac: firstOnline.mac.name })
              : t('No Mac reachable. Is Tailscale running on the iPhone?')}
        </Txt>
      </View>

      <BottomSheet visible={menu} onClose={() => setMenu(false)} title={t('Devices')}>
        <SheetList
          items={[
            { id: 'refresh', label: t('Search again'), subtitle: t('Refresh devices in the tailnet') },
            { id: 'add', label: t('Add Mac by address') },
            { id: 'settings', label: t('Settings') },
          ]}
          onSelect={(k) => {
            setMenu(false)
            if (k === 'refresh') void refresh()
            if (k === 'add') router.push('/add-mac')
            if (k === 'settings') router.push('/settings')
          }}
        />
      </BottomSheet>
    </Screen>
  )
}
