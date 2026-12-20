// Vier Tabs unten (Start, Projekte, Geräte, Bibliothek) mit eigener Leiste im Claude-Stil.
import { Tabs } from 'expo-router/js-tabs'
import { TabBar } from '@/components/TabBar'
import { useTheme } from '@/theme'

export default function TabsLayout() {
  const { c } = useTheme()
  return (
    <Tabs tabBar={(props) => <TabBar {...props} />} screenOptions={{ headerShown: false, sceneStyle: { backgroundColor: c.bg } }}>
      <Tabs.Screen name="index" options={{ title: 'Start' }} />
      <Tabs.Screen name="projects" options={{ title: 'Projekte' }} />
      <Tabs.Screen name="devices" options={{ title: 'Geräte' }} />
      <Tabs.Screen name="library" options={{ title: 'Bibliothek' }} />
    </Tabs>
  )
}
