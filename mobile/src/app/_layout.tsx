// Root: load fonts, hold the splash, providers (settings → Macs → sidebar). Stack without a header:
// the tabs at the bottom, above them detail screens, sheets and the artifact as a full-screen modal.
import { useEffect, useRef } from 'react'
import { Alert, Appearance, View } from 'react-native'
import { router, Stack } from 'expo-router'
import * as SplashScreen from 'expo-splash-screen'
import { StatusBar } from 'expo-status-bar'
import { useFonts } from 'expo-font'
import { SafeAreaProvider } from 'react-native-safe-area-context'
// Import the font weights one by one: the bulk import would pull every weight of every family into the bundle
import { Inter_400Regular } from '@expo-google-fonts/inter/400Regular'
import { Inter_500Medium } from '@expo-google-fonts/inter/500Medium'
import { Inter_600SemiBold } from '@expo-google-fonts/inter/600SemiBold'
import { Inter_700Bold } from '@expo-google-fonts/inter/700Bold'
import { Inter_400Regular_Italic } from '@expo-google-fonts/inter/400Regular_Italic'
import { SpaceGrotesk_500Medium } from '@expo-google-fonts/space-grotesk/500Medium'
import { SpaceGrotesk_600SemiBold } from '@expo-google-fonts/space-grotesk/600SemiBold'
import { SpaceGrotesk_700Bold } from '@expo-google-fonts/space-grotesk/700Bold'
import { SpaceMono_400Regular } from '@expo-google-fonts/space-mono/400Regular'
import { JetBrainsMono_400Regular } from '@expo-google-fonts/jetbrains-mono/400Regular'
import { JetBrainsMono_500Medium } from '@expo-google-fonts/jetbrains-mono/500Medium'
import { DrawerOverlay } from '@/components/Drawer'
import { RootError } from '@/components/SafeBoundary'
import { installCrashLog, readLastError, markLastErrorShown } from '@/lib/crashLog'
import { DrawerProvider } from '@/state/drawer'
import { RemoteProvider } from '@/state/remote'
import { SidebarProvider } from '@/state/sidebar'
import { SettingsProvider, useSettings } from '@/state/settings'
import { useTheme } from '@/theme'
import { t } from '@/i18n'

void SplashScreen.preventAutoHideAsync()
installCrashLog()

/** Last net: a render error anywhere shows a notice with "Try again" instead of ending the app. */
export const ErrorBoundary = RootError

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts({
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
    Inter_400Regular_Italic,
    SpaceGrotesk_500Medium,
    SpaceGrotesk_600SemiBold,
    SpaceGrotesk_700Bold,
    SpaceMono_400Regular,
    JetBrainsMono_400Regular,
    JetBrainsMono_500Medium,
  })

  return (
    <SafeAreaProvider>
      <SettingsProvider>
        <RemoteProvider>
          <SidebarProvider>
            <DrawerProvider>
              <Shell ready={fontsLoaded || !!fontError} />
            </DrawerProvider>
          </SidebarProvider>
        </RemoteProvider>
      </SettingsProvider>
    </SafeAreaProvider>
  )
}

function Shell({ ready }: { ready: boolean }) {
  const { c, isDark } = useTheme()
  const { loaded, settings } = useSettings()
  const show = ready && loaded
  const language = settings.language
  // Language at the last effect with the app shown; null while settings are still loading
  const shownLanguage = useRef<string | null>(null)

  useEffect(() => {
    if (show) void SplashScreen.hideAsync()
  }, [show])

  // Ended unexpectedly last time: say so once, with the reason (stays in the file for diagnosis)
  useEffect(() => {
    if (!show) return
    const last = readLastError()
    if (!last || last.shown || !last.fatal) return
    markLastErrorShown()
    Alert.alert(t('Alraune was closed unexpectedly'), t('Last time the app ended because of an error: {message}', { message: last.message.slice(0, 300) }))
  }, [show])

  // Language change: the tree below is rebuilt via key (so every text is translated again), then we go back to
  // Settings, where the change was made.
  useEffect(() => {
    const before = shownLanguage.current
    shownLanguage.current = show ? language : null
    if (!show || before === null || before === language) return
    const id = setTimeout(() => {
      try {
        router.navigate('/settings')
      } catch {
        /* navigation not ready yet */
      }
    }, 0)
    return () => clearTimeout(id)
  }, [language, show])

  // The system parts of the app (clock on top, keyboard, dialogs) follow the appearance chosen here, not the device's
  const appearance = settings.appearance
  useEffect(() => {
    if (loaded) Appearance.setColorScheme(appearance === 'system' ? 'auto' : appearance)
  }, [loaded, appearance])

  if (!show) return null
  return (
    <View key={language} style={{ flex: 1, backgroundColor: c.bg }}>
      <StatusBar style={isDark ? 'light' : 'dark'} />
      {/* On iOS the screen decides about the clock's color, <StatusBar> alone has no effect there */}
      <Stack screenOptions={{ headerShown: false, statusBarStyle: isDark ? 'light' : 'dark', contentStyle: { backgroundColor: c.bg } }}>
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="artifact/[id]" options={{ presentation: 'fullScreenModal' }} />
        <Stack.Screen name="simulator/[id]" options={{ presentation: 'fullScreenModal' }} />
        <Stack.Screen name="new-thread" options={{ presentation: 'modal', contentStyle: { backgroundColor: c.pop } }} />
        <Stack.Screen name="new-project" options={{ presentation: 'modal', contentStyle: { backgroundColor: c.pop } }} />
        <Stack.Screen name="runa-task" options={{ presentation: 'modal', contentStyle: { backgroundColor: c.pop } }} />
        <Stack.Screen name="add-mac" options={{ presentation: 'modal', contentStyle: { backgroundColor: c.pop } }} />
        <Stack.Screen name="threads" options={{ contentStyle: { backgroundColor: c.side } }} />
        <Stack.Screen name="settings/connectors" options={{ contentStyle: { backgroundColor: c.side } }} />
        <Stack.Screen name="settings/skills" options={{ contentStyle: { backgroundColor: c.side } }} />
        <Stack.Screen name="settings/plugins" options={{ contentStyle: { backgroundColor: c.side } }} />
        <Stack.Screen name="settings/routing" options={{ contentStyle: { backgroundColor: c.side } }} />
        <Stack.Screen name="settings/usage" options={{ contentStyle: { backgroundColor: c.side } }} />
        <Stack.Screen name="settings/permissions" options={{ contentStyle: { backgroundColor: c.side } }} />
        <Stack.Screen name="settings/notifications" options={{ contentStyle: { backgroundColor: c.side } }} />
      </Stack>
      <DrawerOverlay />
    </View>
  )
}
