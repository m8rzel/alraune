// Mitteilungen: Berechtigung anfragen, getrennte Schalter für Entscheidungen und Threads, Testmitteilung.
import { useEffect, useState } from 'react'
import { AppState, Linking, View } from 'react-native'
import { Bell, CircleCheck, MessageCircleQuestion } from 'lucide-react-native'
import { SettingsPage } from '@/components/SettingsPage'
import { Button, Group, Notice, Row, Toggle, Txt } from '@/components/ui'
import { t } from '@/i18n'
import { getNotificationPermission, presentNotification, requestNotificationPermission, type NotificationPermission } from '@/lib/notifications'
import { useSettings } from '@/state/settings'
import { useTheme } from '@/theme'

/** English source text for t(). */
const PERMISSION_TEXT: Record<NotificationPermission, string> = {
  granted: 'allowed',
  undetermined: 'not asked yet',
  denied: 'off in iOS Settings',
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
    <SettingsPage title={t('Notifications')}>
      <Group>
        <Row first left={icon(Bell, granted ? c.ok : c.muted)} title={t('Notifications on this iPhone')} subtitle={permission ? t(PERMISSION_TEXT[permission]) : t('checking …')} />
      </Group>
      {permission === 'undetermined' ? <Button title={t('Allow notifications')} onPress={() => void ask()} busy={busy} /> : null}
      {permission === 'denied' ? <Notice tone="warn" text={t('Notifications are turned off for Alraune.')} action={t('iOS Settings')} onAction={() => void Linking.openSettings()} /> : null}

      <Group>
        <Row
          first
          left={icon(MessageCircleQuestion, c.link)}
          title={t('New decisions')}
          subtitle={t('when Alraune asks you something')}
          right={<Toggle value={settings.notifyDecisions} onChange={(v) => update({ notifyDecisions: v })} label={t('Notify about new decisions')} />}
        />
        <Row
          left={icon(CircleCheck, c.ok)}
          title={t('Finished threads')}
          subtitle={t('done, review, needs you, failed')}
          right={<Toggle value={settings.notifyThreads} onChange={(v) => update({ notifyThreads: v })} label={t('Notify about finished threads')} />}
        />
      </Group>

      <View style={{ gap: 10 }}>
        <Txt size={12.5} color={c.muted}>
          {t('Notifications arrive while Alraune is open on the iPhone – even when you are on another page. With the app closed, it would take real push notifications via Apple (APNs) and a server that does not exist yet.')}
        </Txt>
        <Txt size={12.5} color={c.muted}>
          {t('Tapping opens the thread or project.')}
        </Txt>
      </View>

      {granted ? (
        <Button
          title={t('Send test notification')}
          variant="ghost"
          onPress={() => void presentNotification('Alraune', t('This is what notifications look like.'), null)}
        />
      ) : null}
    </SettingsPage>
  )
}
