// Tab bar at the bottom like in the Claude iOS app: icons only, the active tab sits on a pill.
// On the devices icon a small dot shows whether a Mac is unreachable.
import { Pressable, useWindowDimensions, View } from 'react-native'
import type { BottomTabBarProps } from 'expo-router/js-tabs'
import { Folder, House, Library, MessageCircle, Monitor, type LucideIcon } from 'lucide-react-native'
import { useRemote } from '@/state/remote'
import { useTheme } from '@/theme'
import { RunaAvatar } from './runa/RunaFigure'
import { floatSurface } from './Screen'
import { t } from '@/i18n'

const TABS: Record<string, { Icon: LucideIcon | null; label: string }> = {
  index: { Icon: House, label: 'Home' },
  chats: { Icon: MessageCircle, label: 'Chats' },
  runa: { Icon: null, label: 'Runa' },
  projects: { Icon: Folder, label: 'Projects' },
  devices: { Icon: Monitor, label: 'Devices' },
  library: { Icon: Library, label: 'Library' },
}

export function TabBar({ state, navigateToTab, insets }: BottomTabBarProps) {
  const { c, isDark } = useTheme()
  const { conns, demo } = useRemote()
  // Six tabs also have to fit on a narrow screen
  const tabW = Math.min(52, (useWindowDimensions().width - 44) / 6)
  const offline = !demo && conns.some((x) => x.state === 'offline')
  const allOnline = conns.length > 0 && conns.every((x) => x.state === 'online')

  return (
    <View style={{ backgroundColor: c.bg, paddingTop: 6, paddingBottom: Math.max(insets.bottom - 6, 10), alignItems: 'center' }} accessibilityRole="tablist">
      <View style={[floatSurface(c, isDark), { flexDirection: 'row', alignItems: 'center', gap: 4, padding: 4, borderRadius: 28 }]}>
        {state.routes.map((route, i) => {
          const tab = TABS[route.name]
          if (!tab) return null
          const on = state.index === i
          const { Icon } = tab
          const statusDot = route.name === 'devices' && (offline || allOnline)
          return (
            <Pressable
              key={route.key}
              onPress={() => !on && navigateToTab(route.key)}
              accessibilityRole="tab"
              accessibilityLabel={route.name === 'devices' && offline ? t('{tab}, a Mac is unreachable', { tab: t(tab.label) }) : t(tab.label)}
              accessibilityState={{ selected: on }}
              style={({ pressed }) => ({
                width: tabW,
                height: 44,
                borderRadius: 22,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: on ? c.raised2 : pressed ? c.hover : 'transparent',
              })}
            >
              {Icon ? <Icon size={22} color={on ? c.ink : c.muted} strokeWidth={on ? 2 : 1.8} /> : <RunaAvatar size={30} style={{ opacity: on ? 1 : 0.75 }} />}
              {statusDot ? (
                <View style={{ position: 'absolute', top: 9, right: 12, width: 7, height: 7, borderRadius: 4, borderWidth: 1, borderColor: on ? c.raised2 : c.pop, backgroundColor: offline ? c.danger : c.run }} />
              ) : null}
            </Pressable>
          )
        })}
      </View>
    </View>
  )
}
