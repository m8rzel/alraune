// Anleitung, wenn kein eingetragener Mac antwortet: meist fehlt Tailscale auf dem iPhone, ist aus oder mit einem
// anderen Konto angemeldet – oder Alraune läuft auf dem Mac nicht. Die App kann eine fremde VPN-Verbindung nicht
// selbst prüfen, deshalb zeigt sie die Schritte der Reihe nach, statt nur „nicht erreichbar“ zu melden.
import { Linking, View } from 'react-native'
import { router } from 'expo-router'
import { useTheme } from '@/theme'
import { Button, Card, Txt } from './ui'

const TAILSCALE_APP_STORE = 'https://apps.apple.com/app/tailscale/id1470499037'

const STEPS: { title: string; text: string }[] = [
  { title: 'Tailscale installieren', text: 'Die kostenlose Tailscale-App aus dem App Store auf dieses iPhone laden.' },
  { title: 'Mit demselben Konto anmelden', text: 'In Tailscale mit dem Konto anmelden, mit dem auch dein Mac verbunden ist.' },
  { title: 'Verbindung einschalten', text: 'In Tailscale den Schalter auf „Verbunden“ stellen. iOS fragt einmal, ob Tailscale ein VPN anlegen darf: erlauben.' },
  { title: 'Alraune auf dem Mac öffnen', text: 'Der Mac muss wach sein, Alraune laufen und unter Einstellungen → Geräte die Steuerung vom iPhone erlaubt sein. Dann verbindet sich die App von selbst.' },
]

export function ConnectGuide({ macNames, error }: { macNames: string[]; error?: string | null }) {
  const { c } = useTheme()
  return (
    <Card label="Anleitung: iPhone mit dem Mac verbinden" style={{ marginTop: 20, padding: 18, gap: 14 }}>
      <View style={{ gap: 4 }}>
        <Txt size={17} weight="semibold">
          So verbindest du dein iPhone
        </Txt>
        <Txt size={14} color={c.muted} style={{ lineHeight: 20 }}>
          {`${macNames.join(', ')} ${macNames.length > 1 ? 'antworten' : 'antwortet'} nicht. Die App erreicht deine Macs über Tailscale – das fehlt hier wohl noch oder ist aus.`}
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
              {s.title}
            </Txt>
            <Txt size={14} color={c.muted} style={{ lineHeight: 20 }}>
              {s.text}
            </Txt>
          </View>
        </View>
      ))}
      <View style={{ gap: 8, paddingTop: 2 }}>
        <Button title="Tailscale im App Store" onPress={() => void Linking.openURL(TAILSCALE_APP_STORE).catch(() => {})} />
        <Button title="Mac-Adresse prüfen" variant="sec" onPress={() => router.push('/settings')} />
      </View>
      {error ? (
        <Txt size={12} color={c.muted} style={{ lineHeight: 17 }}>
          {`Meldung: ${error}`}
        </Txt>
      ) : null}
    </Card>
  )
}
