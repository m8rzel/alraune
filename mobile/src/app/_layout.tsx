// Wurzel: Schriften laden, Splash halten, Provider (Einstellungen → Macs → Seitenleiste), Stack ohne Kopfzeile.
import { useEffect } from 'react'
import { View } from 'react-native'
import { Stack } from 'expo-router'
import * as SplashScreen from 'expo-splash-screen'
import { StatusBar } from 'expo-status-bar'
import { useFonts } from 'expo-font'
import { SafeAreaProvider } from 'react-native-safe-area-context'
// Schnitte einzeln importieren: der Sammelimport zöge alle Schnitte jeder Familie ins Bundle
import { Inter_400Regular } from '@expo-google-fonts/inter/400Regular'
import { Inter_500Medium } from '@expo-google-fonts/inter/500Medium'
import { Inter_600SemiBold } from '@expo-google-fonts/inter/600SemiBold'
import { Inter_700Bold } from '@expo-google-fonts/inter/700Bold'
import { SpaceGrotesk_500Medium } from '@expo-google-fonts/space-grotesk/500Medium'
import { SpaceGrotesk_600SemiBold } from '@expo-google-fonts/space-grotesk/600SemiBold'
import { SpaceGrotesk_700Bold } from '@expo-google-fonts/space-grotesk/700Bold'
import { SpaceMono_400Regular } from '@expo-google-fonts/space-mono/400Regular'
import { JetBrainsMono_400Regular } from '@expo-google-fonts/jetbrains-mono/400Regular'
import { JetBrainsMono_500Medium } from '@expo-google-fonts/jetbrains-mono/500Medium'
import { DrawerOverlay } from '@/components/Drawer'
import { DrawerProvider } from '@/state/drawer'
import { RemoteProvider } from '@/state/remote'
import { SettingsProvider, useSettings } from '@/state/settings'
import { useTheme } from '@/theme'

void SplashScreen.preventAutoHideAsync()

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts({
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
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
          <DrawerProvider>
            <Shell ready={fontsLoaded || !!fontError} />
          </DrawerProvider>
        </RemoteProvider>
      </SettingsProvider>
    </SafeAreaProvider>
  )
}

function Shell({ ready }: { ready: boolean }) {
  const { c, isDark } = useTheme()
  const { loaded } = useSettings()
  const show = ready && loaded

  useEffect(() => {
    if (show) void SplashScreen.hideAsync()
  }, [show])

  if (!show) return null
  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      <StatusBar style={isDark ? 'light' : 'dark'} />
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: c.bg } }}>
        <Stack.Screen name="index" options={{ animation: 'none' }} />
        <Stack.Screen name="projects" options={{ animation: 'none' }} />
        <Stack.Screen name="library" options={{ animation: 'none' }} />
        <Stack.Screen name="devices" options={{ animation: 'none' }} />
        <Stack.Screen name="new-thread" options={{ presentation: 'modal', contentStyle: { backgroundColor: c.pop } }} />
        <Stack.Screen name="add-mac" options={{ presentation: 'modal', contentStyle: { backgroundColor: c.pop } }} />
      </Stack>
      <DrawerOverlay />
    </View>
  )
}
