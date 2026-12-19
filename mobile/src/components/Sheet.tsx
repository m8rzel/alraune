// Sheets von unten (.sheet): Auswahlliste und Aktionsmenü. RN-Modal, damit es über allem liegt.
import type { ReactNode } from 'react'
import { Modal, Pressable, ScrollView, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Check } from 'lucide-react-native'
import { fonts, useTheme } from '@/theme'
import { Txt } from './ui'

export function BottomSheet({ visible, onClose, title, children }: { visible: boolean; onClose: () => void; title?: string; children: ReactNode }) {
  const { c } = useTheme()
  const insets = useSafeAreaInsets()
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={{ flex: 1, justifyContent: 'flex-end' }}>
        <Pressable style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: c.scrim }} onPress={onClose} accessibilityLabel="Schließen" accessibilityRole="button" />
        <View style={{ backgroundColor: c.pop, borderTopLeftRadius: 28, borderTopRightRadius: 28, paddingBottom: insets.bottom + 12, maxHeight: '80%' }}>
          <View style={{ width: 36, height: 5, borderRadius: 3, backgroundColor: c.line2, alignSelf: 'center', marginTop: 8 }} />
          {title ? (
            <Text accessibilityRole="header" style={{ fontFamily: fonts.display, fontSize: 16, color: c.ink, textAlign: 'center', paddingVertical: 12 }}>
              {title}
            </Text>
          ) : (
            <View style={{ height: 12 }} />
          )}
          <ScrollView contentContainerStyle={{ paddingHorizontal: 12, gap: 2 }}>{children}</ScrollView>
        </View>
      </View>
    </Modal>
  )
}

export interface SheetItem {
  id: string
  label: string
  subtitle?: string | null
  danger?: boolean
  /** Ausgegraut mit Hinweis, z. B. „kommt später“. */
  disabledHint?: string
}

/** Liste zum Auswählen oder als Aktionsmenü; `selected` zeigt einen Haken. */
export function SheetList({ items, selected, onSelect }: { items: SheetItem[]; selected?: string | null; onSelect: (id: string) => void }) {
  const { c } = useTheme()
  return (
    <>
      {items.map((it) => {
        const disabled = !!it.disabledHint
        return (
          <Pressable
            key={it.id}
            onPress={() => onSelect(it.id)}
            disabled={disabled}
            accessibilityRole="button"
            accessibilityState={{ selected: selected === it.id, disabled }}
            style={({ pressed }) => ({
              flexDirection: 'row',
              alignItems: 'center',
              gap: 12,
              minHeight: 50,
              paddingHorizontal: 12,
              borderRadius: 12,
              backgroundColor: pressed ? c.hover : 'transparent',
              opacity: disabled ? 0.45 : 1,
            })}
          >
            <View style={{ flex: 1, paddingVertical: 8 }}>
              <Txt weight="medium" color={it.danger ? c.danger : c.ink}>
                {it.label}
              </Txt>
              {it.subtitle || it.disabledHint ? (
                <Txt size={12.5} color={c.muted}>
                  {it.disabledHint ?? it.subtitle}
                </Txt>
              ) : null}
            </View>
            {selected === it.id ? <Check size={18} color={c.accent} strokeWidth={2} /> : null}
          </Pressable>
        )
      })}
    </>
  )
}
