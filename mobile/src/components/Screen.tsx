// Screen frame like in the Claude iOS app: floating header buttons above the content (on the left round: menu, back
// or close; on the right a pill with New and "…"), optionally a small title in the middle. Below it the content scrolls,
// at the top a gradient fades it out softly. At the bottom optionally the input field above the keyboard.
import { isValidElement, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { Keyboard, KeyboardAvoidingView, PanResponder, Platform, Pressable, ScrollView, Text, View, type ScrollViewInstance } from 'react-native'
import { router } from 'expo-router'
import { BottomTabBarHeightContext } from 'expo-router/js-tabs'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg'
import { ChevronLeft, Ellipsis, Menu, SquarePen, X } from 'lucide-react-native'
import { fonts, useTheme, type Palette } from '@/theme'
import { useDrawer } from '@/state/drawer'
import { Txt } from './ui'
import { t } from '@/i18n'

/** Height of the header zone below the safe area. */
export const HEADER_H = 56

/** Surface of the floating buttons: light, slightly transparent, fine border, soft shadow. */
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

/** Round floating button (on the left in the header). */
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

/** Pill on the right in the header: several icons side by side in one surface. */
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
 * Floating header. `nav` determines the left button; `onNew`/`onMore` form the pill on the right
 * (default for `onNew`: open a new thread; `onNew={null}` hides New).
 */
export function Header({
  nav = 'menu',
  onNav,
  title,
  icon,
  subtitle,
  onNew,
  onMore,
  tools = [],
  right,
}: {
  nav?: NavKind
  onNav?: () => void
  title?: string
  /** In front of the title, e.g. the project's icon. */
  icon?: ReactNode
  subtitle?: string | null
  onNew?: (() => void) | null
  onMore?: () => void
  /** More buttons before "New" and "…". */
  tools?: { label: string; onPress: () => void; icon: ReactNode }[]
  /** Replaces the pill on the right completely. */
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
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: '100%' }}>
            {icon}
            <Text accessibilityRole="header" numberOfLines={1} style={{ flexShrink: 1, fontFamily: fonts.display, fontSize: 15, letterSpacing: -0.15, color: c.ink }}>
              {title}
            </Text>
          </View>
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

/**
 * Main views (header with the menu button): swiping in from the left screen edge opens the sidebar, as in the
 * Claude iOS app. Only takes over a horizontal move that starts at the edge, so taps and scrolling stay untouched.
 */
function useEdgeSwipe(header: ReactNode) {
  const { setOpen } = useDrawer()
  const props = isValidElement<{ nav?: NavKind; onNav?: unknown }>(header) ? header.props : null
  const enabled = !!props && (props.nav ?? 'menu') === 'menu' && !props.onNav
  const [pan] = useState(() => {
    let opened = false
    return PanResponder.create({
      onMoveShouldSetPanResponderCapture: (_, g) => g.x0 < 24 && g.dx > 8 && Math.abs(g.dy) < Math.abs(g.dx),
      onPanResponderGrant: () => {
        opened = false
      },
      onPanResponderMove: (_, g) => {
        if (!opened && (g.dx > 28 || g.vx > 0.4)) {
          opened = true
          setOpen(true)
        }
      },
    })
  })
  return enabled ? pan.panHandlers : undefined
}

/** Gradient behind the header: fades out scrolling content below the buttons. */
function TopFade({ color }: { color: string }) {
  const insets = useSafeAreaInsets()
  const solid = insets.top + HEADER_H - 4
  const fade = 24
  // Opaque surface behind the buttons, below it a short gradient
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
  fade = true,
  scrollRef,
  onContentSizeChange,
  fill,
}: {
  header: ReactNode
  children: ReactNode
  footer?: ReactNode
  scroll?: boolean
  gap?: number
  bg?: string
  /** Soft gradient below the header (off when the content is a page with its own look). */
  fade?: boolean
  scrollRef?: React.RefObject<ScrollViewInstance | null>
  onContentSizeChange?: () => void
  /** The content reaches at least to the bottom edge, without padding there (for a surface of its own). */
  fill?: boolean
}) {
  const { c } = useTheme()
  const insets = useSafeAreaInsets()
  const background = bg ?? c.bg
  const topPad = insets.top + HEADER_H + 8
  // Inside the tabs the tab bar already sits above the bottom safe area
  const inTabs = useContext(BottomTabBarHeightContext) !== undefined
  const edge = useEdgeSwipe(header)
  // Chats (scrollRef + onContentSizeChange): when the keyboard opens, the newest messages slide up with the
  // input field instead of disappearing behind the keyboard
  const chat = !!scrollRef && !!onContentSizeChange
  useEffect(() => {
    if (!chat || !scrollRef) return
    const toEnd = () => requestAnimationFrame(() => scrollRef.current?.scrollToEnd({ animated: true }))
    const subs = [Keyboard.addListener('keyboardWillShow', toEnd), Keyboard.addListener('keyboardDidShow', toEnd)]
    return () => subs.forEach((s) => s.remove())
  }, [chat, scrollRef])
  // Android reports the new size before the content is on the screen: scrolling to the end right away stops at the old
  // end, so a long chat would open at its first message. Repeat it once the content is there.
  const later = useRef<ReturnType<typeof setTimeout>[]>([])
  useEffect(() => () => later.current.forEach(clearTimeout), [])
  const sizeChanged = () => {
    onContentSizeChange?.()
    if (Platform.OS !== 'android' || !onContentSizeChange) return
    later.current.forEach(clearTimeout)
    later.current = [50, 250].map((ms) => setTimeout(onContentSizeChange, ms))
  }
  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: background }} behavior="padding">
      <View style={{ flex: 1 }} {...edge}>
        {scroll ? (
          <ScrollView
            ref={scrollRef}
            style={{ flex: 1 }}
            contentContainerStyle={{ paddingHorizontal: 18, paddingTop: topPad, paddingBottom: fill ? 0 : footer ? 16 : 28 + (inTabs ? 0 : insets.bottom), gap, ...(fill ? { flexGrow: 1 } : null) }}
            keyboardDismissMode="interactive"
            keyboardShouldPersistTaps="handled"
            onContentSizeChange={sizeChanged}
            // Never pull the chat away from under the finger
            onScrollBeginDrag={() => later.current.forEach(clearTimeout)}
          >
            {children}
          </ScrollView>
        ) : (
          <View style={{ flex: 1, paddingTop: topPad }}>{children}</View>
        )}
        {fade ? <TopFade color={background} /> : null}
        {header}
      </View>
      {footer}
    </KeyboardAvoidingView>
  )
}
