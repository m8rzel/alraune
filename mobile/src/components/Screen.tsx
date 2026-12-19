// Bildschirm-Rahmen: Kopfzeile (.top) mit Safe-Area oben, Inhalt, optional Eingabefeld unten über der Tastatur.
import type { ReactNode } from 'react'
import { KeyboardAvoidingView, Platform, ScrollView, Text, View, type ScrollViewInstance } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Menu } from 'lucide-react-native'
import { fonts, useTheme } from '@/theme'
import { useDrawer } from '@/state/drawer'
import { IconButton, Txt } from './ui'

export function TopBar({ left, title, subtitle, right, titleNode }: { left?: ReactNode; title?: string; subtitle?: ReactNode; right?: ReactNode; titleNode?: ReactNode }) {
  const { c } = useTheme()
  const insets = useSafeAreaInsets()
  return (
    <View style={{ paddingTop: insets.top + 6, paddingHorizontal: 12, paddingBottom: 8, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      {left ?? <View style={{ width: 44 }} />}
      <View style={{ flex: 1, minWidth: 0, alignItems: 'center' }}>
        {titleNode ?? (
          <Text accessibilityRole="header" numberOfLines={1} style={{ fontFamily: fonts.display, fontSize: 16, letterSpacing: -0.16, color: c.ink }}>
            {title}
          </Text>
        )}
        {typeof subtitle === 'string' ? (
          <Txt size={12} color={c.muted} lines={1}>
            {subtitle}
          </Txt>
        ) : (
          subtitle
        )}
      </View>
      {right ?? <View style={{ width: 44 }} />}
    </View>
  )
}

/** Menü-Knopf, öffnet die Seitenleiste. */
export function DrawerButton() {
  const { setOpen } = useDrawer()
  const { c } = useTheme()
  return <IconButton label="Seitenleiste öffnen" onPress={() => setOpen(true)} icon={<Menu size={22} color={c.ink} strokeWidth={1.8} />} />
}

export function Screen({
  top,
  children,
  footer,
  scroll = true,
  gap = 18,
  bg,
  scrollRef,
  onContentSizeChange,
}: {
  top: ReactNode
  children: ReactNode
  footer?: ReactNode
  scroll?: boolean
  gap?: number
  bg?: string
  scrollRef?: React.RefObject<ScrollViewInstance | null>
  onContentSizeChange?: () => void
}) {
  const { c } = useTheme()
  const insets = useSafeAreaInsets()
  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: bg ?? c.bg }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      {top}
      {scroll ? (
        <ScrollView
          ref={scrollRef}
          style={{ flex: 1 }}
          contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 4, paddingBottom: footer ? 16 : insets.bottom + 24, gap }}
          keyboardDismissMode="interactive"
          keyboardShouldPersistTaps="handled"
          onContentSizeChange={onContentSizeChange}
        >
          {children}
        </ScrollView>
      ) : (
        <View style={{ flex: 1 }}>{children}</View>
      )}
      {footer}
    </KeyboardAvoidingView>
  )
}
