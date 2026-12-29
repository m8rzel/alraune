// Basic building blocks after alraune-mobile.css: text, buttons, chips, cards, groups, rows, segments, switches.
// Styling inline from the theme tokens, no StyleSheet objects.
import { useEffect, useState, type ReactNode } from 'react'
import { AccessibilityInfo, ActivityIndicator, Animated, Platform, Pressable, Switch, Text, View, type StyleProp, type TextStyle, type ViewStyle } from 'react-native'
import { ChevronRight } from 'lucide-react-native'
import { SvgXml } from 'react-native-svg'
import { fonts, radius, useTheme } from '@/theme'
import type { DotKind } from '@/lib/format'
import { harnessMeta } from '@/lib/format'
import { HARNESS_ICONS } from '@/lib/harnessIcons'

type Weight = 'regular' | 'medium' | 'semibold' | 'bold'
const weightFont: Record<Weight, string> = { regular: fonts.regular, medium: fonts.medium, semibold: fonts.semibold, bold: fonts.bold }

export function Txt({
  children,
  size = 15,
  weight = 'regular',
  color,
  lines,
  style,
  selectable,
}: {
  children: ReactNode
  size?: number
  weight?: Weight
  color?: string
  lines?: number
  style?: StyleProp<TextStyle>
  selectable?: boolean
}) {
  const { c } = useTheme()
  return (
    <Text numberOfLines={lines} selectable={selectable} style={[{ fontFamily: weightFont[weight], fontSize: size, lineHeight: Math.round(size * 1.45), color: color ?? c.ink }, style]}>
      {children}
    </Text>
  )
}

/** Heading in Space Grotesk (.disp). */
export function Display({ children, size = 34, weight = 'medium', style, lines }: { children: ReactNode; size?: number; weight?: 'medium' | 'semibold' | 'bold'; style?: StyleProp<TextStyle>; lines?: number }) {
  const { c } = useTheme()
  const family = weight === 'bold' ? fonts.displayBold : weight === 'semibold' ? fonts.display : fonts.displayMedium
  return (
    <Text numberOfLines={lines} style={[{ fontFamily: family, fontSize: size, lineHeight: Math.round(size * 1.12), letterSpacing: -0.025 * size, color: c.ink }, style]}>
      {children}
    </Text>
  )
}

/** Section label in Space Mono, uppercase (.lbl). */
export function Label({ children, style }: { children: string; style?: StyleProp<TextStyle> }) {
  const { c } = useTheme()
  return <Text style={[{ fontFamily: fonts.label, fontSize: 11, letterSpacing: 0.44, color: c.muted, textTransform: 'uppercase' }, style]}>{children}</Text>
}

/** Label on the left, optional link on the right (e.g. "All devices"). */
export function SectionHeader({ title, action, onAction }: { title: string; action?: string; onAction?: () => void }) {
  const { c } = useTheme()
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', minHeight: 22 }}>
      <Label style={{ flex: 1 }}>{title}</Label>
      {action && onAction ? (
        <Pressable onPress={onAction} accessibilityRole="link" hitSlop={12}>
          <Txt size={13} color={c.link}>
            {action}
          </Txt>
        </Pressable>
      ) : null}
    </View>
  )
}

/** Round 44 pt button with an icon (.ib). */
export function IconButton({
  icon,
  label,
  onPress,
  filled,
  size = 44,
  disabled,
}: {
  icon: ReactNode
  label: string
  onPress?: () => void
  filled?: boolean
  size?: number
  disabled?: boolean
}) {
  const { c } = useTheme()
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || !onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={size < 44 ? (44 - size) / 2 : 0}
      style={({ pressed }) => ({
        width: size,
        height: size,
        borderRadius: size / 2,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: filled ? c.raised2 : pressed ? c.hover : 'transparent',
        opacity: disabled ? 0.4 : 1,
      })}
    >
      {icon}
    </Pressable>
  )
}

export function Dot({ kind, size = 8 }: { kind: DotKind; size?: number }) {
  const { c } = useTheme()
  if (kind === 'busy') return <PulseDot size={size} color={c.muted} />
  if (kind === 'none') return <View style={{ width: size, height: size }} />
  if (kind === 'new') return <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: c.accent }} />
  const bg = kind === 'run' ? c.run : kind === 'wait' ? c.wait : kind === 'err' ? c.danger : c.line2
  return (
    <View
      style={{
        width: size + (kind === 'run' ? 6 : 0),
        height: size + (kind === 'run' ? 6 : 0),
        borderRadius: (size + 6) / 2,
        backgroundColor: kind === 'run' ? c.runRing : 'transparent',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: bg }} />
    </View>
  )
}

/** Grauer, pulsierender Punkt: arbeitet gerade (ohne Animation bei „Bewegung reduzieren“). */
function PulseDot({ size, color }: { size: number; color: string }) {
  const [opacity] = useState(() => new Animated.Value(1))
  useEffect(() => {
    let loop: Animated.CompositeAnimation | null = null
    let alive = true
    void AccessibilityInfo.isReduceMotionEnabled().then((reduce) => {
      if (!alive || reduce) return
      loop = Animated.loop(
        Animated.sequence([
          Animated.timing(opacity, { toValue: 0.35, duration: 800, useNativeDriver: true }),
          Animated.timing(opacity, { toValue: 1, duration: 800, useNativeDriver: true }),
        ])
      )
      loop.start()
    })
    return () => {
      alive = false
      loop?.stop()
    }
  }, [opacity])
  return <Animated.View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: color, opacity }} />
}

/** Chip (.chip): neutral, on (.on) or accent (.acc). */
export function Chip({ children, icon, variant = 'default', onPress, label }: { children: ReactNode; icon?: ReactNode; variant?: 'default' | 'on' | 'acc'; onPress?: () => void; label?: string }) {
  const { c } = useTheme()
  const bg = variant === 'on' ? c.ink : variant === 'acc' ? c.accentSoft : c.bg
  const fg = variant === 'on' ? c.bg : variant === 'acc' ? c.link : c.text2
  const border = variant === 'on' ? c.ink : variant === 'acc' ? 'transparent' : c.line2
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole={onPress ? 'button' : undefined}
      accessibilityLabel={label}
      accessibilityState={{ selected: variant === 'on' }}
      hitSlop={7}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 6, height: 30, paddingHorizontal: 11, borderRadius: radius.chip, borderWidth: 1, borderColor: border, backgroundColor: bg }}
    >
      {icon}
      {typeof children === 'string' ? (
        <Txt size={13} weight="medium" color={fg} lines={1}>
          {children}
        </Txt>
      ) : (
        children
      )}
    </Pressable>
  )
}

/** Pill in the input bar (.pill). */
export function Pill({ children, icon, onPress, label, style }: { children: string; icon?: ReactNode; onPress?: () => void; label?: string; style?: StyleProp<ViewStyle> }) {
  const { c } = useTheme()
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole={onPress ? 'button' : undefined}
      accessibilityLabel={label ?? children}
      hitSlop={7}
      style={[{ flexDirection: 'row', alignItems: 'center', gap: 5, height: 30, paddingHorizontal: 10, borderRadius: 15, backgroundColor: c.raised2, maxWidth: 160 }, style]}
    >
      {icon}
      <Txt size={12.5} weight="medium" color={c.text2} lines={1} style={{ flexShrink: 1 }}>
        {children}
      </Txt>
    </Pressable>
  )
}

export function Tag({ children, variant = 'default', dot }: { children: string; variant?: 'default' | 'ok' | 'warn' | 'danger'; dot?: boolean }) {
  const { c } = useTheme()
  const bg = variant === 'ok' ? c.okBg : variant === 'warn' ? c.warnBg : variant === 'danger' ? c.dangerBg : c.raised2
  const fg = variant === 'ok' ? c.ok : variant === 'warn' ? c.warn : variant === 'danger' ? c.danger : c.text2
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
        paddingHorizontal: 8,
        paddingVertical: 2,
        borderRadius: 6,
        backgroundColor: bg,
        borderWidth: variant === 'warn' ? 1 : 0,
        borderColor: c.warnLine,
      }}
    >
      {dot ? <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: variant === 'ok' ? c.run : fg }} /> : null}
      <Txt size={12} weight="medium" color={fg}>
        {children}
      </Txt>
    </View>
  )
}

/** Card (.card); a button with onPress. */
export function Card({
  children,
  onPress,
  style,
  label,
  tone = 'default',
}: {
  children: ReactNode
  onPress?: () => void
  style?: StyleProp<ViewStyle>
  label?: string
  tone?: 'default' | 'warn' | 'dashed' | 'pop'
}) {
  const { c, isDark } = useTheme()
  const base: ViewStyle = {
    backgroundColor: tone === 'warn' ? c.warnBg : tone === 'dashed' ? 'transparent' : tone === 'pop' ? c.pop : c.raised,
    borderWidth: 1,
    borderColor: tone === 'warn' ? c.warnLine : c.line,
    borderStyle: tone === 'dashed' ? 'dashed' : 'solid',
    borderRadius: radius.card,
    padding: 14,
  }
  if (tone === 'pop') Object.assign(base, { shadowColor: '#000', shadowOpacity: isDark ? 0.5 : 0.1, shadowRadius: 15, shadowOffset: { width: 0, height: 8 } })
  if (!onPress) return <View style={[base, style]}>{children}</View>
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} style={({ pressed }) => [base, { opacity: pressed ? 0.7 : 1 }, style]}>
      {children}
    </Pressable>
  )
}

/** Group of rows (.group). */
export function Group({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const { c } = useTheme()
  return <View style={[{ backgroundColor: c.raised, borderRadius: radius.group, overflow: 'hidden' }, style]}>{children}</View>
}

/**
 * Row in a group (.row). `first` suppresses the separator at the top.
 * `disabledHint` shows the entry greyed out with a hint (e.g. "coming later").
 */
export function Row({
  title,
  subtitle,
  left,
  right,
  onPress,
  first,
  chevron,
  disabledHint,
  danger,
  label,
}: {
  title: string
  subtitle?: string | null
  left?: ReactNode
  right?: ReactNode
  onPress?: () => void
  first?: boolean
  chevron?: boolean
  disabledHint?: string
  danger?: boolean
  label?: string
}) {
  const { c } = useTheme()
  const disabled = !!disabledHint
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || !onPress}
      accessibilityRole={onPress ? 'button' : undefined}
      accessibilityLabel={label ?? (disabledHint ? `${title}, ${disabledHint}` : title)}
      accessibilityState={{ disabled }}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        paddingVertical: 12,
        paddingHorizontal: 14,
        minHeight: 52,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: c.line,
        backgroundColor: pressed ? c.hover : 'transparent',
        opacity: disabled ? 0.5 : 1,
      })}
    >
      {left}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Txt weight="medium" lines={1} color={danger ? c.danger : c.ink}>
          {title}
        </Txt>
        {subtitle || disabledHint ? (
          <Txt size={12.5} color={c.muted} lines={1}>
            {disabledHint ?? subtitle}
          </Txt>
        ) : null}
      </View>
      {right}
      {chevron ? <ChevronRight size={18} color={c.muted} strokeWidth={1.8} /> : null}
    </Pressable>
  )
}

/** Colored square icon in settings rows (.ico). */
export function IconTile({ children, color }: { children: ReactNode; color: string }) {
  return <View style={{ width: 30, height: 30, borderRadius: 8, backgroundColor: color, alignItems: 'center', justifyContent: 'center' }}>{children}</View>
}

export function Button({
  title,
  onPress,
  variant = 'pri',
  icon,
  disabled,
  busy,
  style,
  height = 44,
}: {
  title: string
  onPress?: () => void
  variant?: 'pri' | 'sec' | 'ghost' | 'danger'
  icon?: ReactNode
  disabled?: boolean
  busy?: boolean
  style?: StyleProp<ViewStyle>
  height?: number
}) {
  const { c } = useTheme()
  const bg = variant === 'pri' ? c.accent : variant === 'sec' ? c.raised2 : variant === 'danger' ? c.dangerBg : 'transparent'
  const fg = variant === 'pri' ? '#ffffff' : variant === 'danger' ? c.danger : c.ink
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || busy || !onPress}
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ disabled: !!disabled, busy: !!busy }}
      style={({ pressed }) => [
        {
          height: Math.max(height, 36),
          minHeight: 36,
          borderRadius: 12,
          paddingHorizontal: 16,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 8,
          backgroundColor: bg,
          borderWidth: variant === 'ghost' ? 1 : 0,
          borderColor: c.line2,
          opacity: disabled ? 0.45 : pressed ? 0.8 : 1,
        },
        style,
      ]}
    >
      {busy ? <ActivityIndicator color={fg} size="small" /> : icon}
      <Txt size={height < 40 ? 13.5 : 15} weight="semibold" color={fg}>
        {title}
      </Txt>
    </Pressable>
  )
}

/** Segmented control (.seg). */
export function Segmented<T extends string>({ options, value, onChange }: { options: { id: T; label: string }[]; value: T; onChange: (v: T) => void }) {
  const { c } = useTheme()
  return (
    <View style={{ flexDirection: 'row', backgroundColor: c.raised2, borderRadius: 11, padding: 3, gap: 2 }} accessibilityRole="tablist">
      {options.map((o) => {
        const on = o.id === value
        return (
          <Pressable
            key={o.id}
            onPress={() => onChange(o.id)}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            hitSlop={{ top: 6, bottom: 6 }}
            style={{
              flex: 1,
              height: 32,
              borderRadius: 8,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: on ? c.pop : 'transparent',
              shadowColor: '#000',
              shadowOpacity: on ? 0.12 : 0,
              shadowRadius: 3,
              shadowOffset: { width: 0, height: 1 },
            }}
          >
            <Txt size={13.5} weight="medium" color={on ? c.ink : c.text2}>
              {o.label}
            </Txt>
          </Pressable>
        )
      })}
    </View>
  )
}

export function Radio({ on }: { on: boolean }) {
  const { c } = useTheme()
  return <View style={{ width: 22, height: 22, borderRadius: 11, borderWidth: on ? 7 : 2, borderColor: on ? c.accent : c.line2 }} />
}

/** Choice card with a radio (decision, device choice). */
export function OptionCard({ on, onPress, title, subtitle, left, disabled, label }: { on: boolean; onPress?: () => void; title: string; subtitle?: string | null; left?: ReactNode; disabled?: boolean; label?: string }) {
  const { c } = useTheme()
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || !onPress}
      accessibilityRole="radio"
      accessibilityLabel={label ?? title}
      accessibilityState={{ checked: on, disabled: !!disabled }}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        paddingVertical: 10,
        paddingHorizontal: 12,
        minHeight: 48,
        borderRadius: 12,
        borderWidth: on ? 1.5 : 1,
        borderColor: on ? c.accent : c.line2,
        backgroundColor: on ? c.accentSoft : 'transparent',
        opacity: disabled ? 0.5 : 1,
      }}
    >
      <Radio on={on} />
      {left}
      <View style={{ flex: 1 }}>
        <Txt size={14.5} weight="semibold">
          {title}
        </Txt>
        {subtitle ? (
          <Txt size={12.5} color={c.muted}>
            {subtitle}
          </Txt>
        ) : null}
      </View>
    </Pressable>
  )
}

export function Toggle({ value, onChange, label, disabled }: { value: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  const { c } = useTheme()
  return <Switch value={value} onValueChange={onChange} disabled={disabled} accessibilityLabel={label} trackColor={{ true: c.run, false: c.line2 }} ios_backgroundColor={c.line2} thumbColor={Platform.OS === 'android' ? '#ffffff' : undefined} />
}

/** Harness logo in a tile, as on the desktop (HarnessLogo.tsx); a harness without a logo shows its initials. */
export function HarnessBadge({ harness, size = 30 }: { harness: string; size?: number }) {
  const { c } = useTheme()
  const icon = HARNESS_ICONS[harness]
  if (icon) {
    const inner = Math.round(size * 0.64)
    return (
      <View style={{ width: size, height: size, borderRadius: size * 0.26, backgroundColor: c.bg, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: c.line2 }}>
        <SvgXml xml={icon} width={inner} height={inner} color={c.ink} accessible={false} />
      </View>
    )
  }
  const m = harnessMeta(harness)
  return (
    <View style={{ width: size, height: size, borderRadius: size * 0.26, backgroundColor: m.color, alignItems: 'center', justifyContent: 'center' }}>
      <Text style={{ fontFamily: fonts.displayBold, fontSize: size * 0.43, color: '#ffffff' }}>{m.short}</Text>
    </View>
  )
}

/** Progress bar (.bar). */
export function Bar({ value }: { value: number }) {
  const { c } = useTheme()
  const pct = Math.max(0, Math.min(1, value))
  return (
    <View style={{ height: 6, borderRadius: 3, backgroundColor: c.raised2, overflow: 'hidden' }}>
      <View style={{ width: `${pct * 100}%`, height: '100%', borderRadius: 3, backgroundColor: c.accent }} />
    </View>
  )
}

/** Hint or error row. */
export function Notice({ text, tone = 'info', action, onAction }: { text: string; tone?: 'info' | 'error' | 'warn'; action?: string; onAction?: () => void }) {
  const { c } = useTheme()
  const bg = tone === 'error' ? c.dangerBg : tone === 'warn' ? c.warnBg : c.accentSoft
  const fg = tone === 'error' ? c.danger : tone === 'warn' ? c.warn : c.link
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10, paddingHorizontal: 12, borderRadius: 12, backgroundColor: bg }} accessibilityRole="alert">
      <Txt size={13} color={fg} style={{ flex: 1 }}>
        {text}
      </Txt>
      {action && onAction ? (
        <Pressable onPress={onAction} accessibilityRole="button" hitSlop={12} style={{ minHeight: 32, justifyContent: 'center' }}>
          <Txt size={13} weight="semibold" color={fg}>
            {action}
          </Txt>
        </Pressable>
      ) : null}
    </View>
  )
}

export function Empty({ text }: { text: string }) {
  const { c } = useTheme()
  return (
    <View style={{ paddingVertical: 28, alignItems: 'center' }}>
      <Txt size={14} color={c.muted} style={{ textAlign: 'center' }}>
        {text}
      </Txt>
    </View>
  )
}

export function Loading() {
  const { c } = useTheme()
  return (
    <View style={{ paddingVertical: 28, alignItems: 'center' }}>
      <ActivityIndicator color={c.muted} />
    </View>
  )
}
