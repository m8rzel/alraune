// Berechtigungen des Macs (nur lesen): Stufe und Heikel-Liste. Ändern geht bewusst nur am Mac.
import { View } from 'react-native'
import { Lock } from 'lucide-react-native'
import type { PermissionLevel, PermissionsSummary, SensitiveId } from '@/api/contract'
import { DataState, DetailRow, MacSwitch, SettingsPage, useSelectedMacData } from '@/components/SettingsPage'
import { Group, Label, Radio, Tag, Txt } from '@/components/ui'
import { useTheme } from '@/theme'

// Wie PERMISSION_LEVELS und SENSITIVE_ITEMS im Desktop (src/shared/api/phase2.ts)
const LEVELS: { id: PermissionLevel; label: string; hint: string }[] = [
  { id: 'free', label: 'Frei', hint: 'Alles ohne Nachfrage. Nur ausdrücklich Abgelehntes bleibt gesperrt.' },
  { id: 'workspace', label: 'Frei im Arbeitsordner', hint: 'Lesen überall, schreiben und ausführen im Arbeitsordner ohne Nachfrage. Gefragt wird nur bei Heiklem.' },
  { id: 'ask', label: 'Nachfragen', hint: 'Jeder Befehl außer den Mustern „ohne Rückfrage“ braucht deine Freigabe.' },
]
const SENSITIVE: { id: SensitiveId; label: string; hint: string }[] = [
  { id: 'outsideWrite', label: 'Löschen oder Überschreiben außerhalb des Arbeitsordners', hint: 'rm, mv, cp, sed -i, Umleitungen auf Pfade außerhalb' },
  { id: 'sudo', label: 'sudo und erhöhte Rechte', hint: 'sudo, doas, su, pkexec' },
  { id: 'publish', label: 'git push und Veröffentlichen', hint: 'git push, npm publish, docker push, gh release …' },
  { id: 'credentials', label: 'Schlüssel und Anmeldedaten', hint: '~/.ssh, ~/.aws, Schlüsselbund, .env außerhalb …' },
  { id: 'system', label: 'Systemeinstellungen', hint: 'defaults write, launchctl, crontab …' },
  { id: 'remote', label: 'Befehle auf anderen Rechnern', hint: 'ssh, scp, sftp, rsync' },
]

export default function PermissionsScreen() {
  const { c } = useTheme()
  const d = useSelectedMacData<PermissionsSummary>('permissions', (t) => t.call('permissions.global.get'))
  const p = d.data

  return (
    <SettingsPage title="Berechtigungen" subtitle={d.conn?.mac.name}>
      <MacSwitch conns={d.conns} value={d.macId} onChange={d.setMacId} />
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10, paddingHorizontal: 12, borderRadius: 12, backgroundColor: c.accentSoft }}>
        <Lock size={16} color={c.link} strokeWidth={1.8} />
        <Txt size={13} color={c.link} style={{ flex: 1 }}>
          Nur zur Ansicht. Berechtigungen änderst du am Mac unter Einstellungen → Rechte – so kann sie niemand vom Telefon aus aufweichen.
        </Txt>
      </View>
      <DataState loading={d.loading} error={d.error} hasData={!!p} empty={false} emptyText="" onRetry={() => void d.reload()} offline={d.conn?.state === 'offline'} />
      {p ? (
        <>
          <View style={{ gap: 8 }}>
            <Label>Stufe</Label>
            <Group>
              {LEVELS.map((l, i) => (
                <DetailRow key={l.id} first={i === 0} left={<Radio on={p.level === l.id} />} title={l.label} description={l.hint} label={`${l.label}${p.level === l.id ? ', aktiv' : ''}`} />
              ))}
            </Group>
          </View>
          <View style={{ gap: 8 }}>
            <Label>Heikles – Nachfrage</Label>
            <Group>
              {SENSITIVE.map((s, i) => {
                const asks = p.sensitive[s.id]
                return <DetailRow key={s.id} first={i === 0} title={s.label} meta={s.hint} right={asks ? <Tag variant="ok">fragt</Tag> : <Tag variant="warn">fragt nicht</Tag>} />
              })}
            </Group>
            <Txt size={12.5} color={c.muted}>
              {p.level === 'workspace' ? 'Die Liste gilt in der Stufe „Frei im Arbeitsordner“.' : 'Die Liste wirkt nur in der Stufe „Frei im Arbeitsordner“.'}
            </Txt>
          </View>
          {p.updatedAt ? (
            <Txt size={12} color={c.muted} style={{ textAlign: 'center' }}>
              {`Zuletzt am Mac geändert: ${new Date(p.updatedAt).toLocaleString('de-DE', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}`}
            </Txt>
          ) : null}
        </>
      ) : null}
    </SettingsPage>
  )
}
