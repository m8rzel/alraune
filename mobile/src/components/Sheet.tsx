// Sheets from the bottom (.sheet): choice list and action menu. RN modal, so it lies above everything.
import type { ReactNode } from 'react'
import { ActivityIndicator, Modal, Pressable, ScrollView, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Check } from 'lucide-react-native'
import { fonts, useTheme } from '@/theme'
import { Txt } from './ui'
import { t } from '@/i18n'

export function BottomSheet({ visible, onClose, title, footer, children }: { visible: boolean; onClose: () => void; title?: string; /** Stays in place below the scrolling content. */ footer?: ReactNode; children: ReactNode }) {
  const { c } = useTheme()
  const insets = useSafeAreaInsets()
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={{ flex: 1, justifyContent: 'flex-end' }}>
        <Pressable style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: c.scrim }} onPress={onClose} accessibilityLabel={t('Close')} accessibilityRole="button" />
        <View style={{ backgroundColor: c.pop, borderTopLeftRadius: 28, borderTopRightRadius: 28, paddingBottom: insets.bottom + 12, maxHeight: '80%' }}>
          <View style={{ width: 36, height: 5, borderRadius: 3, backgroundColor: c.line2, alignSelf: 'center', marginTop: 8 }} />
          {title ? (
            <Text accessibilityRole="header" style={{ fontFamily: fonts.display, fontSize: 16, color: c.ink, textAlign: 'center', paddingVertical: 12 }}>
              {title}
            </Text>
          ) : (
            <View style={{ height: 12 }} />
          )}
          <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ paddingHorizontal: 12, gap: 2 }} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
            {children}
          </ScrollView>
          {footer}
        </View>
      </View>
    </Modal>
  )
}

export interface SheetItem {
  id: string
  label: string
  subtitle?: string | null
  left?: ReactNode
  danger?: boolean
  /** Greyed out with a hint, e.g. "coming later". */
  disabledHint?: string
  /** Shows a spinner while the tap is being worked on. */
  busy?: boolean
  /** Not tappable right now, e.g. while another row is busy. */
  inactive?: boolean
}

/** List for choosing or as an action menu; `selected` shows a check mark. */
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
            disabled={disabled || it.inactive}
            accessibilityRole="button"
            // A picture on the left is decoration (the harness tile would be read as letters)
            accessibilityLabel={it.left ? [it.label, it.disabledHint ?? it.subtitle].filter(Boolean).join(', ') : undefined}
            accessibilityState={{ selected: selected === it.id, disabled: disabled || !!it.inactive, busy: !!it.busy }}
            style={({ pressed }) => ({
              flexDirection: 'row',
              alignItems: 'center',
              gap: 12,
              minHeight: 50,
              paddingHorizontal: 12,
              borderRadius: 12,
              backgroundColor: pressed ? c.hover : 'transparent',
              opacity: disabled || (it.inactive && !it.busy) ? 0.45 : 1,
            })}
          >
            {it.left}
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
            {it.busy ? <ActivityIndicator color={c.muted} /> : null}
            {selected === it.id ? <Check size={18} color={c.accent} strokeWidth={2} /> : null}
          </Pressable>
        )
      })}
    </>
  )
}

/** Details as rows "label … value" (e.g. Mac, branch, status); tappable with onPress. */
export function SheetInfo({ rows }: { rows: { label: string; value: string; onPress?: () => void }[] }) {
  const { c } = useTheme()
  return (
    <View style={{ marginHorizontal: 4, marginBottom: 8, borderRadius: 16, backgroundColor: c.raised, overflow: 'hidden' }}>
      {rows.map((r, i) => (
        <Pressable
          key={r.label}
          onPress={r.onPress}
          disabled={!r.onPress}
          accessibilityRole={r.onPress ? 'button' : undefined}
          accessibilityLabel={`${r.label}: ${r.value}`}
          style={({ pressed }) => ({
            flexDirection: 'row',
            alignItems: 'center',
            gap: 12,
            minHeight: 46,
            paddingHorizontal: 14,
            borderTopWidth: i === 0 ? 0 : 1,
            borderTopColor: c.line,
            backgroundColor: pressed ? c.hover : 'transparent',
          })}
        >
          <Txt size={14.5} color={c.muted}>
            {r.label}
          </Txt>
          <Txt size={14.5} weight="medium" lines={1} color={r.onPress ? c.link : c.ink} style={{ flex: 1, textAlign: 'right' }}>
            {r.value}
          </Txt>
        </Pressable>
      ))}
    </View>
  )
}
