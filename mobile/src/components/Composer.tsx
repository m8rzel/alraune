// Eingabefeld wie in der Claude-iOS-App: links ein runder „+“-Knopf (öffnet die Auswahl als Sheet), rechts Mikro
// und ein gefüllter runder Senden-Knopf (Akzent, deaktiviert blass). Keine Chips im Feld – die aktuelle Wahl steht
// höchstens als eine kleine Textzeile darüber. Läuft etwas, wird aus Senden ein Stopp-Knopf.
import { useState, type ReactNode } from 'react'
import { Alert, Pressable, TextInput, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { ArrowUp, Lock, Mic, Plus, Square } from 'lucide-react-native'
import { fonts, useTheme } from '@/theme'
import { Txt } from './ui'

export function Composer({
  placeholder,
  context,
  onPlus,
  onSend,
  busy,
  onStop,
  lockedText,
  lockedAction,
  inline,
  minLines = 1,
}: {
  placeholder: string
  /** Kleine Zeile über dem Feld, z. B. „alraune · Mac mini · sonnet“. Antippen öffnet ebenfalls die Auswahl. */
  context?: string | null
  /** „+“: Auswahl (Projekt, Mac, Modell …) als Sheet. Ohne: Hinweis auf Anhänge. */
  onPlus?: () => void
  /** Liefert true, wenn gesendet wurde (dann wird das Feld geleert). */
  onSend: (text: string) => Promise<boolean>
  /** Läuft gerade etwas? Dann wird aus Senden ein Stopp-Knopf (solange das Feld leer ist). */
  busy?: boolean
  onStop?: () => void
  /** Eingabe gesperrt (z. B. Projekt läuft auf einem anderen Mac). */
  lockedText?: string | null
  lockedAction?: ReactNode
  /** Im Seiteninhalt statt unten angedockt (Startseite). */
  inline?: boolean
  minLines?: number
}) {
  const { c, isDark } = useTheme()
  const insets = useSafeAreaInsets()
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const showStop = !!busy && !!onStop && !text.trim()
  const canSend = !!text.trim() && !sending

  const send = async () => {
    const t = text.trim()
    if (!t || sending) return
    setSending(true)
    const ok = await onSend(t)
    setSending(false)
    if (ok) setText('')
  }

  const plus = onPlus ?? (() => Alert.alert('Anhänge', 'Anhänge vom iPhone kommen später.'))

  const box = (
    <View
      style={{
        borderWidth: 1,
        borderColor: c.line2,
        borderRadius: 26,
        backgroundColor: c.pop,
        paddingHorizontal: 8,
        paddingTop: 8,
        paddingBottom: 8,
        shadowColor: '#000000',
        shadowOpacity: isDark ? 0.45 : 0.07,
        shadowRadius: 16,
        shadowOffset: { width: 0, height: 6 },
      }}
    >
      {lockedText ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 8, paddingVertical: 6 }}>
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
            style={{ fontFamily: fonts.regular, fontSize: 16, lineHeight: 22, color: c.ink, minHeight: 22 * minLines + 10, maxHeight: 160, paddingHorizontal: 8, paddingTop: 4, paddingBottom: 6 }}
          />
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <RoundButton label="Hinzufügen" onPress={plus} bordered>
              <Plus size={20} color={c.text2} strokeWidth={1.9} />
            </RoundButton>
            <View style={{ flex: 1 }} />
            <RoundButton label="Diktieren" onPress={() => Alert.alert('Diktieren', 'Diktieren geht über das Mikrofon der iPhone-Tastatur.')}>
              <Mic size={20} color={c.text2} strokeWidth={1.8} />
            </RoundButton>
            <Pressable
              onPress={showStop ? onStop : () => void send()}
              disabled={!showStop && !canSend}
              accessibilityRole="button"
              accessibilityLabel={showStop ? 'Lauf stoppen' : 'Senden'}
              accessibilityState={{ disabled: !showStop && !canSend }}
              hitSlop={4}
              style={({ pressed }) => ({
                width: 36,
                height: 36,
                borderRadius: 18,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: showStop ? c.ink : canSend ? c.accent : c.accentSoft,
                opacity: pressed ? 0.8 : 1,
              })}
            >
              {showStop ? <Square size={13} color={c.bg} fill={c.bg} strokeWidth={1.8} /> : <ArrowUp size={19} color={canSend ? '#ffffff' : c.link} strokeWidth={2.2} />}
            </Pressable>
          </View>
        </>
      )}
    </View>
  )

  const contextLine =
    context && !lockedText ? (
      <Pressable onPress={onPlus} disabled={!onPlus} accessibilityRole={onPlus ? 'button' : undefined} accessibilityLabel={`Auswahl: ${context}`} style={{ alignSelf: 'center', paddingHorizontal: 10, paddingBottom: 6 }}>
        <Txt size={12} color={c.muted} lines={1} style={{ textAlign: 'center' }}>
          {context}
        </Txt>
      </Pressable>
    ) : null

  if (inline)
    return (
      <View>
        {contextLine}
        {box}
      </View>
    )
  return (
    <View style={{ paddingHorizontal: 12, paddingTop: 6, paddingBottom: Math.max(insets.bottom, 12) + 2, backgroundColor: c.bg }}>
      {contextLine}
      {box}
    </View>
  )
}

function RoundButton({ children, label, onPress, bordered }: { children: ReactNode; label: string; onPress: () => void; bordered?: boolean }) {
  const { c } = useTheme()
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={4}
      style={({ pressed }) => ({
        width: 36,
        height: 36,
        borderRadius: 18,
        alignItems: 'center',
        justifyContent: 'center',
        borderWidth: bordered ? 1 : 0,
        borderColor: c.line2,
        backgroundColor: pressed ? c.hover : 'transparent',
      })}
    >
      {children}
    </Pressable>
  )
}
