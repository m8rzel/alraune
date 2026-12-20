// Mitteilungen: Berechtigung anfragen, getrennte Schalter für Entscheidungen und Threads, Testmitteilung.
import { useEffect, useState } from 'react'
import { AppState, Linking, View } from 'react-native'
import { Bell, CircleCheck, MessageCircleQuestion } from 'lucide-react-native'
import { SettingsPage } from '@/components/SettingsPage'
import { Button, Group, Notice, Row, Toggle, Txt } from '@/components/ui'
import { getNotificationPermission, presentNotification, requestNotificationPermission, type NotificationPermission } from '@/lib/notifications'
import { useSettings } from '@/state/settings'
import { useTheme } from '@/theme'

const PERMISSION_TEXT: Record<NotificationPermission, string> = {
  granted: 'erlaubt',
  undetermined: 'noch nicht gefragt',
  denied: 'in den iOS-Einstellungen aus',
}

export default function NotificationsScreen() {
  const { c } = useTheme()
  const { settings, update } = useSettings()
  const [permission, setPermission] = useState<NotificationPermission | null>(null)
  const [busy, setBusy] = useState(false)

  // Beim Öffnen und nach Rückkehr aus den iOS-Einstellungen neu prüfen
  useEffect(() => {
    void getNotificationPermission().then(setPermission)
    const sub = AppState.addEventListener('change', (s) => s === 'active' && void getNotificationPermission().then(setPermission))
    return () => sub.remove()
  }, [])

  const ask = async () => {
    setBusy(true)
    try {
      setPermission(await requestNotificationPermission())
    } finally {
      setBusy(false)
    }
  }

  const granted = permission === 'granted'
  const icon = (I: typeof Bell, color: string) => <I size={20} color={color} strokeWidth={1.8} />

  return (
    <SettingsPage title="Mitteilungen">
      <Group>
        <Row first left={icon(Bell, granted ? c.ok : c.muted)} title="Mitteilungen auf diesem iPhone" subtitle={permission ? PERMISSION_TEXT[permission] : 'prüfe …'} />
      </Group>
      {permission === 'undetermined' ? <Button title="Mitteilungen erlauben" onPress={() => void ask()} busy={busy} /> : null}
      {permission === 'denied' ? <Notice tone="warn" text="Mitteilungen sind für Alraune ausgeschaltet." action="iOS-Einstellungen" onAction={() => void Linking.openSettings()} /> : null}

      <Group>
        <Row
          first
          left={icon(MessageCircleQuestion, c.link)}
          title="Neue Entscheidungen"
          subtitle="wenn Alraune dich etwas fragt"
          right={<Toggle value={settings.notifyDecisions} onChange={(v) => update({ notifyDecisions: v })} label="Mitteilung bei neuen Entscheidungen" />}
        />
        <Row
          left={icon(CircleCheck, c.ok)}
          title="Fertige Threads"
          subtitle="fertig, Review, braucht dich, Fehler"
          right={<Toggle value={settings.notifyThreads} onChange={(v) => update({ notifyThreads: v })} label="Mitteilung bei fertigen Threads" />}
        />
      </Group>

      <View style={{ gap: 10 }}>
        <Txt size={12.5} color={c.muted}>
          Mitteilungen kommen, solange Alraune auf dem iPhone geöffnet ist – auch wenn du gerade auf einer anderen Seite bist. Bei geschlossener App bräuchte es echte Push-Nachrichten über Apple (APNs) und einen Server, den es dafür noch nicht gibt.
        </Txt>
        <Txt size={12.5} color={c.muted}>
          Antippen öffnet den Thread bzw. das Projekt.
        </Txt>
      </View>

      {granted ? (
        <Button
          title="Testmitteilung senden"
          variant="ghost"
          onPress={() => void presentNotification('Alraune', 'So sehen Mitteilungen aus.', null)}
        />
      ) : null}
    </SettingsPage>
  )
}
