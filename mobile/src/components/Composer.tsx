// Eingabefeld unten (.composer/.cbox): Text, Pillen (Projekt, Gerät, Modell), Senden bzw. Stoppen.
import { useState, type ReactNode } from 'react'
import { Alert, Pressable, TextInput, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { ArrowUp, Lock, Mic, Plus, Square } from 'lucide-react-native'
import { fonts, useTheme } from '@/theme'
import { IconButton, Txt } from './ui'

export function Composer({
  placeholder,
  pills,
  onSend,
  busy,
  onStop,
  lockedText,
  lockedAction,
}: {
  placeholder: string
  pills?: ReactNode
  /** Liefert true, wenn gesendet wurde (dann wird das Feld geleert). */
  onSend: (text: string) => Promise<boolean>
  /** Läuft gerade etwas? Dann wird aus Senden ein Stopp-Knopf (solange das Feld leer ist). */
  busy?: boolean
  onStop?: () => void
  /** Eingabe gesperrt (z. B. Projekt läuft auf einem anderen Mac). */
  lockedText?: string | null
  lockedAction?: ReactNode
}) {
  const { c, isDark } = useTheme()
  const insets = useSafeAreaInsets()
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const showStop = !!busy && !!onStop && !text.trim()

  const send = async () => {
    const t = text.trim()
    if (!t || sending) return
    setSending(true)
    const ok = await onSend(t)
    setSending(false)
    if (ok) setText('')
  }

  return (
    <View style={{ paddingHorizontal: 12, paddingTop: 8, paddingBottom: Math.max(insets.bottom, 12) + 4, backgroundColor: c.bg }}>
      <View
        style={{
          borderWidth: 1,
          borderColor: c.line2,
          borderRadius: 22,
          backgroundColor: c.pop,
          paddingHorizontal: 12,
          paddingTop: 10,
          paddingBottom: 8,
          shadowColor: '#000',
          shadowOpacity: isDark ? 0.5 : 0.08,
          shadowRadius: 15,
          shadowOffset: { width: 0, height: 8 },
        }}
      >
        {lockedText ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 4, paddingVertical: 6 }}>
            <Lock size={16} color={c.muted} strokeWidth={1.8} />
            <Txt size={14} color={c.muted} style={{ flex: 1 }}>
              {lockedText}
            </Txt>
            {lockedAction}
          </View>
        ) : (
          <>
            <TextInput
              value={text}
              onChangeText={setText}
              placeholder={placeholder}
              placeholderTextColor={c.muted}
              multiline
              accessibilityLabel={placeholder}
              style={{ fontFamily: fonts.regular, fontSize: 15, color: c.ink, minHeight: 30, maxHeight: 140, paddingHorizontal: 4, paddingTop: 2, paddingBottom: 8 }}
            />
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <IconButton size={36} label="Anhang" onPress={() => Alert.alert('Anhänge', 'Anhänge vom iPhone kommen später.')} icon={<Plus size={20} color={c.text2} strokeWidth={1.8} />} />
              <View style={{ flexDirection: 'row', gap: 6, flexShrink: 1, overflow: 'hidden' }}>{pills}</View>
              <View style={{ flex: 1 }} />
              <IconButton
                size={36}
                label="Diktieren"
                onPress={() => Alert.alert('Diktieren', 'Diktieren geht über das Mikrofon der iPhone-Tastatur.')}
                icon={<Mic size={20} color={c.text2} strokeWidth={1.8} />}
              />
              <Pressable
                onPress={showStop ? onStop : () => void send()}
                disabled={!showStop && (!text.trim() || sending)}
                accessibilityRole="button"
                accessibilityLabel={showStop ? 'Lauf stoppen' : 'Senden'}
                hitSlop={4}
                style={{
                  width: 36,
                  height: 36,
                  borderRadius: 18,
                  alignItems: 'center',
                  justifyContent: 'center',
                  backgroundColor: showStop ? c.ink : c.accent,
                  opacity: !showStop && (!text.trim() || sending) ? 0.45 : 1,
                }}
              >
                {showStop ? <Square size={14} color={c.bg} fill={c.bg} strokeWidth={1.8} /> : <ArrowUp size={18} color="#ffffff" strokeWidth={2} />}
              </Pressable>
            </View>
          </>
        )}
      </View>
    </View>
  )
}
