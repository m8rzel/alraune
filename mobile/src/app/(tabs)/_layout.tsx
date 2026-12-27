// Six tabs at the bottom (Home, Chats, Runa, Projects, Devices, Library) with a custom bar in the Claude style.
import { Tabs } from 'expo-router/js-tabs'
import { TabBar } from '@/components/TabBar'
import { t } from '@/i18n'
import { useTheme } from '@/theme'

export default function TabsLayout() {
  const { c } = useTheme()
  return (
    <Tabs tabBar={(props) => <TabBar {...props} />} screenOptions={{ headerShown: false, sceneStyle: { backgroundColor: c.bg } }}>
      <Tabs.Screen name="index" options={{ title: t('Home') }} />
      <Tabs.Screen name="chats" options={{ title: t('Chats') }} />
      <Tabs.Screen name="runa" options={{ title: 'Runa' }} />
      <Tabs.Screen name="projects" options={{ title: t('Projects') }} />
      <Tabs.Screen name="devices" options={{ title: t('Devices') }} />
      <Tabs.Screen name="library" options={{ title: t('Library') }} />
    </Tabs>
  )
}
