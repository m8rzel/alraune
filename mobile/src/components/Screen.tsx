// Bildschirm-Rahmen wie in der Claude-iOS-App: schwebende Kopfknöpfe über dem Inhalt (links rund: Menü, Zurück
// oder Schließen; rechts eine Pille mit Neu und „…“), optional ein kleiner Titel mittig. Darunter scrollt der Inhalt,
// oben blendet ein Verlauf ihn sanft aus. Unten optional das Eingabefeld über der Tastatur.
import { useContext, type ReactNode } from 'react'
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, View, type ScrollViewInstance } from 'react-native'
import { router } from 'expo-router'
import { BottomTabBarHeightContext } from 'expo-router/js-tabs'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg'
import { ChevronLeft, Ellipsis, Menu, SquarePen, X } from 'lucide-react-native'
import { fonts, useTheme, type Palette } from '@/theme'
import { useDrawer } from '@/state/drawer'
import { Txt } from './ui'
import { t } from '@/i18n'

/** Höhe der Kopfzone unter der Safe-Area. */
export const HEADER_H = 56

/** Fläche der schwebenden Knöpfe: hell, leicht transparent, feiner Rand, weicher Schatten. */
export function floatSurface(c: Palette, isDark: boolean) {
  return {
    backgroundColor: isDark ? 'rgba(31,31,35,0.86)' : 'rgba(255,255,255,0.88)',
    borderWidth: 1,
    borderColor: c.line,
    shadowColor: '#000000',
    shadowOpacity: isDark ? 0.45 : 0.08,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
  } as const
}

/** Runder schwebender Knopf (links im Kopf). */
export function FloatButton({ icon, label, onPress }: { icon: ReactNode; label: string; onPress: () => void }) {
  const { c, isDark } = useTheme()
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={4}
      style={({ pressed }) => [floatSurface(c, isDark), { width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.7 : 1 }]}
    >
      {icon}
    </Pressable>
  )
}

/** Pille rechts im Kopf: mehrere Symbole nebeneinander in einer Fläche. */
export function FloatPill({ items }: { items: { icon: ReactNode; label: string; onPress: () => void }[] }) {
  const { c, isDark } = useTheme()
  return (
    <View style={[floatSurface(c, isDark), { flexDirection: 'row', alignItems: 'center', height: 42, borderRadius: 21, paddingHorizontal: 3 }]}>
      {items.map((it) => (
        <Pressable
          key={it.label}
          onPress={it.onPress}
          accessibilityRole="button"
          accessibilityLabel={it.label}
          style={({ pressed }) => ({ width: 40, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? c.hover : 'transparent' })}
        >
          {it.icon}
        </Pressable>
      ))}
    </View>
  )
}

export type NavKind = 'menu' | 'back' | 'close'

/**
 * Schwebender Kopf. `nav` bestimmt den linken Knopf; `onNew`/`onMore` bilden die Pille rechts
 * (Standard für `onNew`: neuen Thread öffnen; `onNew={null}` blendet Neu aus).
 */
export function Header({
  nav = 'menu',
  onNav,
  title,
  subtitle,
  onNew,
  onMore,
  tools = [],
  right,
}: {
  nav?: NavKind
  onNav?: () => void
  title?: string
  subtitle?: string | null
  onNew?: (() => void) | null
  onMore?: () => void
  /** Weitere Knöpfe vor „Neu“ und „…“. */
  tools?: { label: string; onPress: () => void; icon: ReactNode }[]
  /** Ersetzt die Pille rechts vollständig. */
  right?: ReactNode
}) {
  const { c } = useTheme()
  const insets = useSafeAreaInsets()
  const { setOpen } = useDrawer()
  const goBack = () => (router.canGoBack() ? router.back() : router.replace('/'))
  const navIcon =
    nav === 'menu' ? <Menu size={20} color={c.ink} strokeWidth={1.9} /> : nav === 'back' ? <ChevronLeft size={22} color={c.ink} strokeWidth={1.9} /> : <X size={20} color={c.ink} strokeWidth={1.9} />
  const navLabel = nav === 'menu' ? t('Open sidebar') : nav === 'back' ? t('Back') : t('Close')
  const navPress = onNav ?? (nav === 'menu' ? () => setOpen(true) : goBack)

  const newPress = onNew === undefined ? () => router.push('/new-thread') : onNew
  const pillItems = [
    ...tools,
    ...(newPress ? [{ label: t('New thread'), onPress: newPress, icon: <SquarePen size={18} color={c.ink} strokeWidth={1.9} /> }] : []),
    ...(onMore ? [{ label: t('More'), onPress: onMore, icon: <Ellipsis size={19} color={c.ink} strokeWidth={1.9} /> }] : []),
  ]

  return (
    <View pointerEvents="box-none" style={{ position: 'absolute', top: 0, left: 0, right: 0, paddingTop: insets.top + 6, paddingHorizontal: 14, height: insets.top + HEADER_H, flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}>
      <FloatButton icon={navIcon} label={navLabel} onPress={navPress} />
      <View pointerEvents="none" style={{ flex: 1, minWidth: 0, alignItems: 'center', justifyContent: 'center', height: 42 }}>
        {title ? (
          <Text accessibilityRole="header" numberOfLines={1} style={{ fontFamily: fonts.display, fontSize: 15, letterSpacing: -0.15, color: c.ink }}>
            {title}
          </Text>
        ) : null}
        {title && subtitle ? (
          <Txt size={11.5} color={c.muted} lines={1} style={{ lineHeight: 15 }}>
            {subtitle}
          </Txt>
        ) : null}
      </View>
      {right ?? (pillItems.length ? <FloatPill items={pillItems} /> : <View style={{ width: 42 }} />)}
    </View>
  )
}

/** Verlauf hinter dem Kopf: blendet scrollenden Inhalt unter den Knöpfen aus. */
function TopFade({ color }: { color: string }) {
  const insets = useSafeAreaInsets()
  const solid = insets.top + HEADER_H - 4
  const fade = 24
  // Deckende Fläche hinter den Knöpfen, darunter ein kurzer Verlauf
  return (
    <View pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0, right: 0, height: solid + fade }}>
      <View style={{ height: solid, backgroundColor: color }} />
      <Svg width="100%" height={fade}>
        <Defs>
          <LinearGradient id="topfade" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={color} stopOpacity={1} />
            <Stop offset="1" stopColor={color} stopOpacity={0} />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height={fade} fill="url(#topfade)" />
      </Svg>
    </View>
  )
}

export function Screen({
  header,
  children,
  footer,
  scroll = true,
  gap = 18,
  bg,
  scrollRef,
  onContentSizeChange,
}: {
  header: ReactNode
  children: ReactNode
  footer?: ReactNode
  scroll?: boolean
  gap?: number
  bg?: string
  scrollRef?: React.RefObject<ScrollViewInstance | null>
  onContentSizeChange?: () => void
}) {
  const { c } = useTheme()
  const insets = useSafeAreaInsets()
  const background = bg ?? c.bg
  const topPad = insets.top + HEADER_H + 8
  // Innerhalb der Tabs liegt die Tab-Leiste schon über der Safe-Area unten
  const inTabs = useContext(BottomTabBarHeightContext) !== undefined
  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: background }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={{ flex: 1 }}>
        {scroll ? (
          <ScrollView
            ref={scrollRef}
            style={{ flex: 1 }}
            contentContainerStyle={{ paddingHorizontal: 18, paddingTop: topPad, paddingBottom: footer ? 16 : 28 + (inTabs ? 0 : insets.bottom), gap }}
            keyboardDismissMode="interactive"
            keyboardShouldPersistTaps="handled"
            onContentSizeChange={onContentSizeChange}
          >
            {children}
          </ScrollView>
        ) : (
          <View style={{ flex: 1, paddingTop: topPad }}>{children}</View>
        )}
        <TopFade color={background} />
        {header}
      </View>
      {footer}
    </KeyboardAvoidingView>
  )
}
