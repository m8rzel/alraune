// Geräte (Devices.dc.html, Kopf im Claude-Stil): eingetragene Macs mit Läufen und Last, weitere Geräte im Tailnet zum Hinzufügen.
import { useState } from 'react'
import { Alert, View } from 'react-native'
import { router } from 'expo-router'
import { Laptop, Monitor, Plus, Server, Wifi } from 'lucide-react-native'
import type { Device, RemoteStatus } from '@/api/contract'
import { Header, Screen } from '@/components/Screen'
import { BottomSheet, SheetList } from '@/components/Sheet'
import { Button, Card, Display, Dot, IconTile, Tag, Txt } from '@/components/ui'
import { errorText } from '@/api/transport'
import { harnessMeta, needsYou, relTime, statusDot } from '@/lib/format'
import { useMacsData } from '@/state/data'
import { useRemote, type MacConn } from '@/state/remote'
import { useTheme } from '@/theme'

const deviceIcon = (name: string, os?: string | null) => (os === 'linux' ? Server : /book|air/i.test(name) ? Laptop : Monitor)

/** Ist dieses Tailnet-Gerät einer der eingetragenen Macs? */
const isKnown = (d: Device, conns: MacConn[]) =>
  conns.some((c) => {
    const a = c.mac.address.toLowerCase().replace(/:\d+$/, '')
    return (d.tailscaleIp && a === d.tailscaleIp) || a.startsWith(`${d.hostname.toLowerCase()}.`) || a === d.hostname.toLowerCase() || c.mac.name === d.name
  })

export default function Devices() {
  const { c } = useTheme()
  const { conns, demo, addMac } = useRemote()
  const [adding, setAdding] = useState<string | null>(null)
  const [menu, setMenu] = useState(false)

  const status = useMacsData<RemoteStatus>('devices-status', (t) => t.call('remote.status'), (e) => e.type === 'thread.updated')
  const devices = useMacsData<Device[]>('devices-list', (t) => t.call('devices.list'), (e) => e.type === 'devices.updated')

  const st = (id: string) => status.results.find((r) => r.conn.mac.id === id)?.data
  const allActive = status.results.flatMap((r) => r.data?.activeThreads ?? [])
  const runningCount = status.results.reduce((n, r) => n + (r.data?.runningThreads ?? 0), 0)
  const waitingCount = allActive.filter((t) => needsYou(t.status)).length
  const offlineCount = conns.filter((x) => x.state === 'offline').length

  // Weitere Geräte aus devices.list aller Macs, ohne die schon eingetragenen
  const others = new Map<string, Device>()
  for (const r of devices.results) for (const d of r.data ?? []) if (!isKnown(d, conns) && !others.has(d.id)) others.set(d.id, d)

  const refresh = async () => {
    await Promise.all(conns.filter((x) => x.state === 'online').map((x) => x.transport.call('devices.refresh').catch(() => null)))
    await Promise.all([status.reload(), devices.reload()])
  }

  const add = async (d: Device) => {
    if (demo) {
      Alert.alert('Demo-Modus', 'Im Demo-Modus lassen sich keine Geräte hinzufügen. Trag zuerst einen echten Mac ein.')
      return
    }
    setAdding(d.id)
    try {
      await addMac(d.tailscaleIp ?? d.hostname)
    } catch (err) {
      Alert.alert(`${d.name} hinzufügen`, errorText(err))
    }
    setAdding(null)
  }

  const firstOnline = conns.find((x) => x.state === 'online' && x.latencyMs !== null)

  return (
    <Screen gap={12} header={<Header nav="menu" onMore={() => setMenu(true)} />}>
      <View style={{ paddingTop: 4, paddingBottom: 6, gap: 2 }}>
        <Display size={28}>Geräte</Display>
        <Txt size={13} color={c.muted}>
          {demo ? 'Demo-Modus · Beispieldaten' : `${conns.length} ${conns.length === 1 ? 'Mac' : 'Macs'} eingetragen`}
        </Txt>
      </View>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        {[
          [runningCount, runningCount === 1 ? 'Thread läuft' : 'Threads laufen'],
          [waitingCount, 'warten auf dich'],
          [offlineCount, 'nicht erreichbar'],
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
          <Card key={cn.mac.id} onPress={() => router.push({ pathname: '/device/[mac]', params: { mac: cn.mac.id } })} label={`${cn.mac.name} öffnen`} style={{ gap: 10 }}>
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
                  Alraune läuft
                </Tag>
              ) : cn.state === 'connecting' ? (
                <Tag>verbinde …</Tag>
              ) : (
                <Tag variant="danger">nicht erreichbar</Tag>
              )}
            </View>
            {cn.state === 'offline' && cn.error ? (
              <Txt size={12.5} color={c.muted} style={{ paddingLeft: 42 }}>
                {cn.error}
              </Txt>
            ) : null}
            {s?.activeThreads.length ? (
              <View style={{ gap: 6, paddingLeft: 42 }}>
                {s.activeThreads.slice(0, 4).map((t) => (
                  <View key={t.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <Dot kind={statusDot(t.status)} />
                    <Txt size={13.5} lines={1} style={{ flex: 1 }}>
                      {t.title}
                    </Txt>
                    <Txt size={12} color={c.muted}>
                      {needsYou(t.status) ? 'prüfen' : harnessMeta(t.harness).label}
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
                {!d.online ? `offline · zuletzt vor ${relTime(d.lastSeen)}` : d.leitstandRunning ? 'Alraune läuft · noch nicht eingetragen' : `online · ohne Alraune`}
              </Txt>
            </View>
            {canAdd ? (
              <Button title="Hinzufügen" variant="ghost" height={36} busy={adding === d.id} onPress={() => void add(d)} />
            ) : !d.online ? (
              <Button title="Aufwecken" variant="ghost" height={36} disabled />
            ) : null}
          </Card>
        )
      })}
      {[...others.values()].some((d) => !d.online) ? (
        <Txt size={12} color={c.muted}>
          Aufwecken kommt später.
        </Txt>
      ) : null}

      <Button title="Mac per Adresse eintragen" variant="sec" icon={<Plus size={18} color={c.ink} strokeWidth={1.8} />} onPress={() => router.push('/add-mac')} />

      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 4, paddingVertical: 4 }}>
        <Wifi size={16} color={c.muted} strokeWidth={1.8} />
        <Txt size={12.5} color={c.muted} style={{ flex: 1 }}>
          {demo
            ? 'Demo-Modus – keine echte Verbindung.'
            : firstOnline
              ? `Verbunden über Tailscale · ${firstOnline.via === 'tailnet' ? 'direkt' : 'Sync'}, ${firstOnline.latencyMs} ms zum ${firstOnline.mac.name}`
              : 'Kein Mac erreichbar. Läuft Tailscale auf dem iPhone?'}
        </Txt>
      </View>

      <BottomSheet visible={menu} onClose={() => setMenu(false)} title="Geräte">
        <SheetList
          items={[
            { id: 'refresh', label: 'Neu suchen', subtitle: 'Geräte im Tailnet aktualisieren' },
            { id: 'add', label: 'Mac per Adresse eintragen' },
            { id: 'settings', label: 'Einstellungen' },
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
