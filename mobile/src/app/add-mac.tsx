// Mac eintragen (Sheet): Adresse prüfen per /leitstand/hello, speichern, dann weitere Macs aus devices.list vorschlagen.
import { useState } from 'react'
import { ScrollView, Text, TextInput, View } from 'react-native'
import { router } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Monitor, X } from 'lucide-react-native'
import { DEFAULT_PEER_PORT, type Device } from '@/api/contract'
import { errorText } from '@/api/transport'
import { Button, Card, IconButton, Label, Notice, Txt } from '@/components/ui'
import { useRemote, type SavedMac } from '@/state/remote'
import { fonts, useTheme } from '@/theme'

export default function AddMac() {
  const { c } = useTheme()
  const insets = useSafeAreaInsets()
  const { addMac, savedMacs, conns, demo } = useRemote()
  const [address, setAddress] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [added, setAdded] = useState<SavedMac | null>(null)
  const [suggestions, setSuggestions] = useState<Device[]>([])
  const [addingId, setAddingId] = useState<string | null>(null)

  const known = (d: Device) => savedMacs.some((m) => m.address === d.tailscaleIp || m.name === d.name)

  const connect = async () => {
    setBusy(true)
    setError(null)
    try {
      const mac = await addMac(address)
      setAdded(mac)
      // Über diesen Mac weitere Geräte mit laufendem Alraune vorschlagen
      const { transportForAddress } = await import('@/api/select')
      const list = await transportForAddress(mac.address)
        .call('devices.list')
        .catch(() => [] as Device[])
      setSuggestions(list.filter((d) => !d.isSelf && d.online && d.leitstandRunning && d.tailscaleIp))
    } catch (err) {
      setError(errorText(err))
    }
    setBusy(false)
  }

  const addSuggestion = async (d: Device) => {
    setAddingId(d.id)
    try {
      await addMac(d.tailscaleIp ?? d.hostname)
    } catch (err) {
      setError(`${d.name}: ${errorText(err)}`)
    }
    setAddingId(null)
  }

  return (
    <View style={{ flex: 1, backgroundColor: c.pop }}>
      <View style={{ width: 36, height: 5, borderRadius: 3, backgroundColor: c.line2, alignSelf: 'center', marginTop: 8 }} />
      <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, paddingTop: 6, paddingBottom: 4 }}>
        <IconButton label="Schließen" onPress={() => router.back()} icon={<X size={22} color={c.ink} strokeWidth={1.8} />} />
        <Text accessibilityRole="header" style={{ flex: 1, textAlign: 'center', fontFamily: fonts.display, fontSize: 16, color: c.ink }}>
          Mac eintragen
        </Text>
        <View style={{ width: 44 }} />
      </View>
      <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: insets.bottom + 24, gap: 16 }} keyboardShouldPersistTaps="handled">
        <Txt size={14} color={c.text2}>
          {`Tailscale muss auf dem iPhone laufen, mit demselben Konto wie der Mac. Adresse ist die Tailscale-IP (100.…) oder der MagicDNS-Name, Port ${DEFAULT_PEER_PORT} wird ergänzt.`}
        </Txt>
        <View style={{ gap: 6 }}>
          <Label>Adresse</Label>
          <TextInput
            value={address}
            onChangeText={setAddress}
            placeholder="100.84.12.7 oder mac-mini.tailnet.ts.net"
            placeholderTextColor={c.muted}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            returnKeyType="go"
            onSubmitEditing={() => void connect()}
            accessibilityLabel="Adresse des Macs"
            style={{ height: 48, borderWidth: 1, borderColor: c.line2, borderRadius: 12, paddingHorizontal: 14, fontFamily: fonts.mono, fontSize: 15, color: c.ink, backgroundColor: c.bg }}
          />
        </View>
        {error ? <Notice tone="error" text={error} /> : null}
        <Button title={busy ? 'Verbinde …' : 'Verbinden'} onPress={() => void connect()} busy={busy} disabled={!address.trim()} />

        {added ? <Notice text={`${added.name} ist eingetragen.${demo ? '' : ' Der Demo-Modus ist aus.'}`} action="Fertig" onAction={() => router.back()} /> : null}

        {suggestions.length ? (
          <View style={{ gap: 8 }}>
            <Label>Weitere Macs mit Alraune</Label>
            {suggestions.map((d) => {
              const done = known(d) || conns.some((x) => x.mac.address === d.tailscaleIp)
              return (
                <Card key={d.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                  <Monitor size={19} color={c.ink} strokeWidth={1.8} />
                  <View style={{ flex: 1 }}>
                    <Txt weight="semibold">{d.name}</Txt>
                    <Txt size={12.5} color={c.muted}>
                      {d.tailscaleIp ?? d.hostname}
                    </Txt>
                  </View>
                  <Button title={done ? 'Eingetragen' : 'Hinzufügen'} variant="ghost" height={36} disabled={done} busy={addingId === d.id} onPress={() => void addSuggestion(d)} />
                </Card>
              )
            })}
          </View>
        ) : null}
      </ScrollView>
    </View>
  )
}
