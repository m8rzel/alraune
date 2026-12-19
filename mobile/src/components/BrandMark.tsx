// Zeichen K1 und Wortmarke, nachgebaut wie src/renderer/src/components/BrandMark.tsx: Der Faden läuft in der
// Zeichenfarbe, die Lücken am Über-/Unterlauf sind echt durchsichtig (Maske), die oben liegenden Stücke kommen darüber.
import { useId } from 'react'
import { Text, View } from 'react-native'
import Svg, { Mask, Path, Rect } from 'react-native-svg'
import { MARK_HALO_WIDTH, MARK_INK_WIDTH, MARK_OVER_INK, MARK_PATHS, MARK_VIEWBOX, PRODUCT_NAME } from '@/lib/brand'
import { fonts, useTheme } from '@/theme'

export function BrandMark({ size = 22, color }: { size?: number; color?: string }) {
  const { c } = useTheme()
  const ink = color ?? c.ink
  const id = `k1-${useId().replace(/[^a-zA-Z0-9]/g, '')}`
  const [loop, ...over] = MARK_PATHS
  return (
    <Svg width={size} height={size} viewBox={MARK_VIEWBOX} accessible={false}>
      <Mask id={id} maskUnits="userSpaceOnUse" x="0" y="0" width="120" height="120">
        <Rect x="0" y="0" width="120" height="120" fill="#ffffff" />
        {over.map((d, i) => (
          <Path key={i} d={d} fill="none" stroke="#000000" strokeWidth={MARK_HALO_WIDTH} strokeLinecap="butt" strokeLinejoin="round" />
        ))}
      </Mask>
      <Path d={loop} fill="none" stroke={ink} strokeWidth={MARK_INK_WIDTH} strokeLinejoin="round" mask={`url(#${id})`} />
      {MARK_OVER_INK.map((d, i) => (
        <Path key={i} d={d} fill="none" stroke={ink} strokeWidth={MARK_INK_WIDTH} strokeLinecap="butt" strokeLinejoin="round" />
      ))}
    </Svg>
  )
}

/** Zeichen + „Alraune“ in Space Grotesk 600. */
export function BrandLockup({ size = 16, markSize }: { size?: number; markSize?: number }) {
  const { c } = useTheme()
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }} accessible accessibilityRole="header" accessibilityLabel={PRODUCT_NAME}>
      <BrandMark size={markSize ?? Math.round(size * 1.375)} />
      <Text style={{ fontFamily: fonts.display, fontSize: size, letterSpacing: -0.01 * size, color: c.ink }}>{PRODUCT_NAME}</Text>
    </View>
  )
}
