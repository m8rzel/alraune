// Settings (Settings.dc.html): name, Macs, harnesses, Face ID, appearance, language, demo mode.
// Routing, connectors, skills, plugins, notifications, quotas and permissions lead to their own pages (app/settings/).
import { useState } from 'react'
import { Alert, Platform, TextInput, View } from 'react-native'
import { router } from 'expo-router'
import Constants from 'expo-constants'
import { Bell, Bot, Cpu, Fingerprint, FlaskConical, Gauge, Languages, Monitor, Palette, Plug, Plus, Puzzle, Route, ScanFace, Shield, Sparkles } from 'lucide-react-native'
import type { HarnessInfo } from '@/api/contract'
import { Header, Screen } from '@/components/Screen'
import { BottomSheet, SheetList } from '@/components/Sheet'
import { Dot, Group, IconTile, Row, Toggle, Txt } from '@/components/ui'
import { LOCALES, t, type Locale } from '@/i18n'
import { useMacsData } from '@/state/data'
import { useDrawer } from '@/state/drawer'
import { useRemote } from '@/state/remote'
import { useSettings, type Appearance } from '@/state/settings'
import { fonts, useTheme } from '@/theme'

const APPEARANCE: Record<Appearance, string> = { system: 'System', light: 'Light', dark: 'Dark' }

export default function SettingsScreen() {
  const { c } = useTheme()
  const { settings, update } = useSettings()
  const { conns, savedMacs, demo, removeMac } = useRemote()
  const { setOpen } = useDrawer()
  const [sheet, setSheet] = useState<'appearance' | 'language' | null>(null)
  const [name, setName] = useState(settings.userName)

  const harness = useMacsData<HarnessInfo[]>('settings-harness', (tr) => tr.call('harness.list'), (e) => e.type === 'harness.updated')
  const firstHarness = harness.results.find((r) => r.data)?.data
  const connected = firstHarness?.filter((h) => h.status === 'connected').length

  const icon = (I: typeof Bell, color: string) => (
    <IconTile color={color}>
      <I size={17} color="#ffffff" strokeWidth={1.8} />
    </IconTile>
  )

  const confirmRemove = (id: string, label: string) =>
    Alert.alert(t('Remove {name}?', { name: label }), t('The Mac disappears from the app. Nothing changes on the Mac itself.'), [
      { text: t('Cancel'), style: 'cancel' },
      { text: t('Remove'), style: 'destructive', onPress: () => removeMac(id) },
    ])

  return (
    <Screen
      bg={c.side}
      gap={20}
      header={<Header nav="back" onNav={() => (router.canGoBack() ? router.back() : setOpen(true))} title={t('Settings')} onNew={null} />}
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
            placeholder={t('Your name (for the greeting)')}
            placeholderTextColor={c.muted}
            accessibilityLabel={t('Your name')}
            returnKeyType="done"
            style={{ fontFamily: fonts.semibold, fontSize: 16, color: c.ink, minHeight: 28 }}
          />
          <Txt size={13} color={c.muted}>
            {demo ? t('Demo mode · sample data') : t('Direct via Tailscale · sync coming')}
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
              subtitle={`${m.address}${cn && !demo ? ` · ${cn.state === 'online' ? t('connected') : cn.state === 'connecting' ? t('connecting …') : t('unreachable')}` : ''}`}
              right={cn && !demo ? <Dot kind={cn.state === 'online' ? 'run' : cn.state === 'connecting' ? 'wait' : 'err'} /> : null}
              onPress={() => confirmRemove(m.id, m.name)}
              label={t('{name}, {address}. Tap to remove', { name: m.name, address: m.address })}
            />
          )
        })}
        <Row first={!savedMacs.length} left={icon(Plus, c.accent)} title={t('Add Mac')} subtitle={t('Tailscale IP or MagicDNS name')} chevron onPress={() => router.push('/add-mac')} />
      </Group>

      <Group>
        <Row first left={icon(Bot, '#c96442')} title="Harnesses" right={<Txt size={14} color={c.muted}>{connected !== undefined ? t('{count} connected', { count: connected }) : '–'}</Txt>} />
        <Row left={icon(Route, '#3e63ff')} title="Routing" subtitle={t('View rules')} chevron onPress={() => router.push('/settings/routing')} />
        <Row left={icon(Cpu, '#26262b')} title={t('Devices')} right={<Txt size={14} color={c.muted}>{String(conns.length)}</Txt>} chevron onPress={() => router.navigate('/devices')} />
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
          title={t('Notifications')}
          subtitle={settings.notifyDecisions || settings.notifyThreads ? [settings.notifyDecisions ? t('Decisions') : null, settings.notifyThreads ? t('finished threads') : null].filter(Boolean).join(', ') : t('off')}
          chevron
          onPress={() => router.push('/settings/notifications')}
        />
        <Row
          left={icon(Platform.OS === 'android' ? Fingerprint : ScanFace, '#26262b')}
          title={t('Face ID for controls')}
          subtitle={t('before stopping, starting, deciding, transferring')}
          right={<Toggle value={settings.faceId} onChange={(v) => update({ faceId: v })} label={t('Face ID for controls')} />}
        />
        <Row left={icon(Palette, '#5f5f67')} title={t('Appearance')} right={<Txt size={14} color={c.muted}>{t(APPEARANCE[settings.appearance])}</Txt>} chevron onPress={() => setSheet('appearance')} />
        <Row
          left={icon(Languages, '#3e63ff')}
          title={t('Language')}
          right={<Txt size={14} color={c.muted}>{LOCALES.find((l) => l.id === settings.language)?.label ?? 'English'}</Txt>}
          chevron
          onPress={() => setSheet('language')}
        />
      </Group>

      <Group>
        <Row
          first
          left={icon(FlaskConical, '#f5a524')}
          title={t('Demo mode')}
          subtitle={savedMacs.length ? t('Sample data instead of your Macs') : t('on until a Mac is added')}
          right={<Toggle value={demo} disabled={!savedMacs.length} onChange={(v) => update({ demoMode: v })} label={t('Demo mode')} />}
        />
      </Group>

      <Group>
        <Row first left={icon(Gauge, '#f5a524')} title={t('Usage and limits')} chevron onPress={() => router.push('/settings/usage')} />
        <Row left={icon(Shield, '#2f8a5b')} title={t('Permissions')} subtitle={t('view only, change on the Mac')} chevron onPress={() => router.push('/settings/permissions')} />
      </Group>

      <Txt size={12} color={c.muted} style={{ textAlign: 'center' }}>{t('Alraune for iPhone {version}', { version: Constants.expoConfig?.version ?? '' })}</Txt>

      <BottomSheet visible={sheet === 'appearance'} onClose={() => setSheet(null)} title={t('Appearance')}>
        <SheetList
          items={(Object.keys(APPEARANCE) as Appearance[]).map((k) => ({ id: k, label: t(APPEARANCE[k]) }))}
          selected={settings.appearance}
          onSelect={(k) => {
            update({ appearance: k as Appearance })
            setSheet(null)
          }}
        />
      </BottomSheet>

      <BottomSheet visible={sheet === 'language'} onClose={() => setSheet(null)} title={t('Language')}>
        <SheetList
          items={LOCALES.map((l) => ({ id: l.id, label: l.label }))}
          selected={settings.language}
          onSelect={(k) => {
            setSheet(null)
            update({ language: k as Locale })
          }}
        />
      </BottomSheet>
    </Screen>
  )
}
