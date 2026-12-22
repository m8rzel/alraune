// Theme access: light/dark per setting (system/light/dark), system follows useColorScheme.
import { useColorScheme } from 'react-native'
import { useSettings } from '@/state/settings'
import { dark, light, type Palette } from './tokens'

export * from './tokens'

export function useTheme(): { c: Palette; isDark: boolean } {
  const system = useColorScheme()
  const { settings } = useSettings()
  const isDark = settings.appearance === 'system' ? system === 'dark' : settings.appearance === 'dark'
  return { c: isDark ? dark : light, isDark }
}

/** Shadow like --shadow in the design (iOS shadow, Android elevation). */
export function shadow(c: Palette) {
  return {
    shadowColor: c.shadowColor,
    shadowOpacity: c.shadowOpacity,
    shadowRadius: 15,
    shadowOffset: { width: 0, height: 10 },
    elevation: 8,
  }
}
