// Icon of a project as on the desktop (ProjectIcon in renderer/src/components/ui.tsx): the symbol chosen there, otherwise
// the project's own image, otherwise its initials in the project color.
import { Image, Text, View } from 'react-native'
import { PROJECT_SYMBOLS } from '@/lib/projectSymbols'
import { projectTint } from '@/lib/projectTint'
import { initials } from '@/lib/sidebarOrder'
import { useProjectLook } from '@/state/sidebar'
import { fonts, useTheme } from '@/theme'

/** Decoration next to the name, so screen readers skip it. */
export function ProjectIcon({ macId, id, name, color, size = 24 }: { macId: string | undefined; id: string; name: string; color?: string | null; size?: number }) {
  const { c, isDark } = useTheme()
  const { symbol, image } = useProjectLook(macId, id)
  const borderRadius = Math.round(size / 4)
  const hidden = { accessible: false, accessibilityElementsHidden: true, importantForAccessibility: 'no-hide-descendants' } as const
  if (image) return <Image {...hidden} source={{ uri: image }} resizeMode="contain" style={{ width: size, height: size, borderRadius }} />
  const tint = projectTint(color, c.bg, isDark)
  const Sym = symbol ? PROJECT_SYMBOLS[symbol] : undefined
  return (
    <View {...hidden} style={{ width: size, height: size, borderRadius, backgroundColor: tint.bg, alignItems: 'center', justifyContent: 'center' }}>
      {Sym ? (
        <Sym size={Math.round(size * 0.6)} color={tint.fg} strokeWidth={2} />
      ) : (
        <Text allowFontScaling={false} style={{ fontFamily: fonts.semibold, fontSize: Math.round(size * 0.42), color: tint.fg }}>
          {initials(name)}
        </Text>
      )}
    </View>
  )
}
