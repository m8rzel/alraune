// Frame for screens shown as a sheet (presentation: 'modal'): title with a close button, content below.
// iOS shows them as a card below the status bar. Android shows them full screen, so the title has to stay clear of the
// status bar, there is nothing to drag down, and the page itself has to make room for the keyboard.
import type { ReactNode } from 'react'
import { KeyboardAvoidingView, Platform, Text, View } from 'react-native'
import { router } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { X } from 'lucide-react-native'
import { fonts, useTheme } from '@/theme'
import { IconButton } from './ui'
import { t } from '@/i18n'

const android = Platform.OS === 'android'

export function SheetPage({ title, children }: { title: string; children: ReactNode }) {
  const { c } = useTheme()
  const insets = useSafeAreaInsets()
  return (
    <KeyboardAvoidingView enabled={android} behavior="padding" style={{ flex: 1, backgroundColor: c.pop, paddingTop: android ? insets.top : 0 }}>
      {android ? null : <View style={{ width: 36, height: 5, borderRadius: 3, backgroundColor: c.line2, alignSelf: 'center', marginTop: 8 }} />}
      <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, paddingTop: 6, paddingBottom: 4 }}>
        <IconButton label={t('Close')} onPress={() => router.back()} icon={<X size={22} color={c.ink} strokeWidth={1.8} />} />
        <Text accessibilityRole="header" style={{ flex: 1, textAlign: 'center', fontFamily: fonts.display, fontSize: 16, color: c.ink }}>
          {title}
        </Text>
        <View style={{ width: 44 }} />
      </View>
      {children}
    </KeyboardAvoidingView>
  )
}
