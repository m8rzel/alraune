// Sheet von unten mit Eingabefeld: wie BottomSheet, aber weicht der Tastatur aus und hält eine feste Fußzeile
// (Eingabe + Absenden) unter dem scrollbaren Inhalt.
import type { ReactNode } from 'react'
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { fonts, useTheme } from '@/theme'
import { t } from '@/i18n'

export function FormSheet({ visible, onClose, title, children, footer }: { visible: boolean; onClose: () => void; title?: string; children?: ReactNode; footer?: ReactNode }) {
  const { c } = useTheme()
  const insets = useSafeAreaInsets()
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView style={{ flex: 1, justifyContent: 'flex-end' }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <Pressable style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: c.scrim }} onPress={onClose} accessibilityLabel={t('Close')} accessibilityRole="button" />
        <View style={{ backgroundColor: c.pop, borderTopLeftRadius: 28, borderTopRightRadius: 28, paddingBottom: insets.bottom + 12, maxHeight: '86%' }}>
          <View style={{ width: 36, height: 5, borderRadius: 3, backgroundColor: c.line2, alignSelf: 'center', marginTop: 8 }} />
          {title ? (
            <Text accessibilityRole="header" style={{ fontFamily: fonts.display, fontSize: 16, color: c.ink, textAlign: 'center', paddingVertical: 12 }}>
              {title}
            </Text>
          ) : (
            <View style={{ height: 12 }} />
          )}
          {children ? (
            <ScrollView style={{ flexGrow: 0, flexShrink: 1 }} contentContainerStyle={{ paddingHorizontal: 16, gap: 10, paddingBottom: 8 }} keyboardShouldPersistTaps="handled">
              {children}
            </ScrollView>
          ) : null}
          {footer ? <View style={{ paddingHorizontal: 16, paddingTop: 8 }}>{footer}</View> : null}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  )
}
