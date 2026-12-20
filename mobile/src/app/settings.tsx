// Einstellungen (Settings.dc.html): Name, Macs, Harnesses, Face ID, Darstellung, Demo-Modus.
// Routing, Connectors, Skills, Plugins, Mitteilungen, Kontingente und Berechtigungen führen auf eigene Seiten (app/settings/).
import { useState } from 'react'
import { Alert, TextInput, View } from 'react-native'
import { router } from 'expo-router'
import Constants from 'expo-constants'
import { Bell, Bot, Cpu, FlaskConical, Gauge, Monitor, Palette, Plug, Plus, Puzzle, Route, ScanFace, Shield, Sparkles } from 'lucide-react-native'
import type { HarnessInfo } from '@/api/contract'
import { Header, Screen } from '@/components/Screen'
import { BottomSheet, SheetList } from '@/components/Sheet'
import { Dot, Group, IconTile, Row, Toggle, Txt } from '@/components/ui'
import { useMacsData } from '@/state/data'
import { useDrawer } from '@/state/drawer'
import { useRemote } from '@/state/remote'
import { useSettings, type Appearance } from '@/state/settings'
import { fonts, useTheme } from '@/theme'

const APPEARANCE: Record<Appearance, string> = { system: 'System', light: 'Hell', dark: 'Dunkel' }

export default function SettingsScreen() {
  const { c } = useTheme()
  const { settings, update } = useSettings()
  const { conns, savedMacs, demo, removeMac } = useRemote()
  const { setOpen } = useDrawer()
  const [sheet, setSheet] = useState<'appearance' | null>(null)
  const [name, setName] = useState(settings.userName)

  const harness = useMacsData<HarnessInfo[]>('settings-harness', (t) => t.call('harness.list'), (e) => e.type === 'harness.updated')
  const firstHarness = harness.results.find((r) => r.data)?.data
  const connected = firstHarness?.filter((h) => h.status === 'connected').length

  const icon = (I: typeof Bell, color: string) => (
    <IconTile color={color}>
      <I size={17} color="#ffffff" strokeWidth={1.8} />
    </IconTile>
  )

  const confirmRemove = (id: string, label: string) =>
    Alert.alert(`${label} entfernen?`, 'Der Mac verschwindet aus der App. Auf dem Mac selbst ändert sich nichts.', [
      { text: 'Abbrechen', style: 'cancel' },
      { text: 'Entfernen', style: 'destructive', onPress: () => removeMac(id) },
    ])

  return (
    <Screen
      bg={c.side}
      gap={20}
      header={<Header nav="back" onNav={() => (router.canGoBack() ? router.back() : setOpen(true))} title="Einstellungen" onNew={null} />}
    >
      <Group style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14 }}>
        <View style={{ width: 48, height: 48, borderRadius: 24, backgroundColor: c.accent, alignItems: 'center', justifyContent: 'center' }}>
          <Txt size={20} weight="bold" color="#ffffff">
            {(name.trim()[0] ?? 'A').toUpperCase()}
          </Txt>
        </View>
        <View style={{ flex: 1 }}>
          <TextInput
            value={name}
            onChangeText={setName}
            onEndEditing={() => update({ userName: name.trim() })}
            placeholder="Dein Name (für die Begrüßung)"
            placeholderTextColor={c.muted}
            accessibilityLabel="Dein Name"
            returnKeyType="done"
            style={{ fontFamily: fonts.semibold, fontSize: 16, color: c.ink, minHeight: 28 }}
          />
          <Txt size={13} color={c.muted}>
            {demo ? 'Demo-Modus · Beispieldaten' : 'Direkt über Tailscale · Sync folgt'}
          </Txt>
        </View>
      </Group>

      <Group>
        {savedMacs.map((m, i) => {
          const cn = conns.find((x) => x.mac.id === m.id)
          return (
            <Row
              key={m.id}
              first={i === 0}
              left={icon(Monitor, '#26262b')}
              title={m.name}
              subtitle={`${m.address}${cn && !demo ? ` · ${cn.state === 'online' ? 'verbunden' : cn.state === 'connecting' ? 'verbinde …' : 'nicht erreichbar'}` : ''}`}
              right={cn && !demo ? <Dot kind={cn.state === 'online' ? 'run' : cn.state === 'connecting' ? 'wait' : 'err'} /> : null}
              onPress={() => confirmRemove(m.id, m.name)}
              label={`${m.name}, ${m.address}. Tippen zum Entfernen`}
            />
          )
        })}
        <Row first={!savedMacs.length} left={icon(Plus, c.accent)} title="Mac hinzufügen" subtitle="Tailscale-IP oder MagicDNS-Name" chevron onPress={() => router.push('/add-mac')} />
      </Group>

      <Group>
        <Row first left={icon(Bot, '#c96442')} title="Harnesses" right={<Txt size={14} color={c.muted}>{connected !== undefined ? `${connected} verbunden` : '–'}</Txt>} />
        <Row left={icon(Route, '#3e63ff')} title="Routing" subtitle="Regeln ansehen" chevron onPress={() => router.push('/settings/routing')} />
        <Row left={icon(Cpu, '#26262b')} title="Geräte" right={<Txt size={14} color={c.muted}>{String(conns.length)}</Txt>} chevron onPress={() => router.navigate('/devices')} />
      </Group>

      <Group>
        <Row first left={icon(Plug, '#2f8a5b')} title="Connectors" chevron onPress={() => router.push('/settings/connectors')} />
        <Row left={icon(Sparkles, '#8a5cf6')} title="Skills" chevron onPress={() => router.push('/settings/skills')} />
        <Row left={icon(Puzzle, '#5f5f67')} title="Plugins" chevron onPress={() => router.push('/settings/plugins')} />
      </Group>

      <Group>
        <Row
          first
          left={icon(Bell, '#d9534f')}
          title="Mitteilungen"
          subtitle={settings.notifyDecisions || settings.notifyThreads ? [settings.notifyDecisions ? 'Entscheidungen' : null, settings.notifyThreads ? 'fertige Threads' : null].filter(Boolean).join(', ') : 'aus'}
          chevron
          onPress={() => router.push('/settings/notifications')}
        />
        <Row
          left={icon(ScanFace, '#26262b')}
          title="Face ID für Steuern"
          subtitle="vor Stoppen, Starten, Entscheiden, Übertragen"
          right={<Toggle value={settings.faceId} onChange={(v) => update({ faceId: v })} label="Face ID für Steuern" />}
        />
        <Row left={icon(Palette, '#5f5f67')} title="Darstellung" right={<Txt size={14} color={c.muted}>{APPEARANCE[settings.appearance]}</Txt>} chevron onPress={() => setSheet('appearance')} />
      </Group>

      <Group>
        <Row
          first
          left={icon(FlaskConical, '#f5a524')}
          title="Demo-Modus"
          subtitle={savedMacs.length ? 'Beispieldaten statt deiner Macs' : 'an, bis ein Mac eingetragen ist'}
          right={<Toggle value={demo} disabled={!savedMacs.length} onChange={(v) => update({ demoMode: v })} label="Demo-Modus" />}
        />
      </Group>

      <Group>
        <Row first left={icon(Gauge, '#f5a524')} title="Nutzung und Kontingente" chevron onPress={() => router.push('/settings/usage')} />
        <Row left={icon(Shield, '#2f8a5b')} title="Berechtigungen" subtitle="nur ansehen, ändern am Mac" chevron onPress={() => router.push('/settings/permissions')} />
      </Group>

      <Txt size={12} color={c.muted} style={{ textAlign: 'center' }}>{`Alraune für iPhone ${Constants.expoConfig?.version ?? ''}`}</Txt>

      <BottomSheet visible={sheet === 'appearance'} onClose={() => setSheet(null)} title="Darstellung">
        <SheetList
          items={(Object.keys(APPEARANCE) as Appearance[]).map((k) => ({ id: k, label: APPEARANCE[k] }))}
          selected={settings.appearance}
          onSelect={(k) => {
            update({ appearance: k as Appearance })
            setSheet(null)
          }}
        />
      </BottomSheet>
    </Screen>
  )
}
