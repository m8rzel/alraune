// Guide when no registered Mac answers: usually Tailscale is missing on the iPhone, is off or signed in with a
// different account – or Alraune is not running on the Mac. The app cannot check a foreign VPN connection
// itself, so it shows the steps in order instead of just reporting "unreachable".
import { Linking, Platform, View } from 'react-native'
import { router } from 'expo-router'
import { useTheme } from '@/theme'
import { Button, Card, Txt } from './ui'
import { t } from '@/i18n'

const TAILSCALE_STORE =
  Platform.OS === 'android' ? 'https://play.google.com/store/apps/details?id=com.tailscale.ipn' : 'https://apps.apple.com/app/tailscale/id1470499037'

const STEPS: { title: string; text: string }[] = [
  { title: 'Install Tailscale', text: 'Get the free Tailscale app from the App Store on this iPhone.' },
  { title: 'Sign in with the same account', text: 'In Tailscale, sign in with the account your Mac is connected to.' },
  { title: 'Turn on the connection', text: 'In Tailscale, set the switch to “Connected”. iOS asks once whether Tailscale may add a VPN: allow it.' },
  { title: 'Open Alraune on the Mac', text: 'The Mac must be awake, Alraune running, and control from the iPhone allowed under Settings → Devices. The app then connects on its own.' },
]

export function ConnectGuide({ macNames, error }: { macNames: string[]; error?: string | null }) {
  const { c } = useTheme()
  return (
    <Card label={t('Guide: connect the iPhone to the Mac')} style={{ marginTop: 20, padding: 18, gap: 14 }}>
      <View style={{ gap: 4 }}>
        <Txt size={17} weight="semibold">
          {t('How to connect your iPhone')}
        </Txt>
        <Txt size={14} color={c.muted} style={{ lineHeight: 20 }}>
          {macNames.length > 1
            ? t('{names} are not responding. The app reaches your Macs via Tailscale – it is probably missing here or turned off.', { names: macNames.join(', ') })
            : t('{names} is not responding. The app reaches your Macs via Tailscale – it is probably missing here or turned off.', { names: macNames.join(', ') })}
        </Txt>
      </View>
      {STEPS.map((s, i) => (
        <View key={s.title} style={{ flexDirection: 'row', gap: 12 }}>
          <View style={{ width: 24, height: 24, borderRadius: 12, backgroundColor: c.accentSoft, alignItems: 'center', justifyContent: 'center' }}>
            <Txt size={13} weight="semibold" color={c.link}>
              {String(i + 1)}
            </Txt>
          </View>
          <View style={{ flex: 1, gap: 2 }}>
            <Txt size={15} weight="semibold">
              {t(s.title)}
            </Txt>
            <Txt size={14} color={c.muted} style={{ lineHeight: 20 }}>
              {t(s.text)}
            </Txt>
          </View>
        </View>
      ))}
      <View style={{ gap: 8, paddingTop: 2 }}>
        <Button title={t('Tailscale in the App Store')} onPress={() => void Linking.openURL(TAILSCALE_STORE).catch(() => {})} />
        <Button title={t('Check Mac address')} variant="sec" onPress={() => router.push('/settings')} />
      </View>
      {error ? (
        <Txt size={12} color={c.muted} style={{ lineHeight: 17 }}>
          {t('Message: {error}', { error })}
        </Txt>
      ) : null}
    </Card>
  )
}
