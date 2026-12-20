// Seitenleiste wie in der Claude-iOS-App: Suche, angepinnte Projekte, die letzten Threads über alle Projekte und
// Macs mit „Alle Threads“ dahinter, unten Links (Connectors, Plugins, Skills, Kontingente) und die Profilzeile.
// Eigenes Overlay-Panel von links über dem Stack; Wischen nach links oder Tippen daneben schließt.
import { useEffect, useState } from 'react'
import { Animated, BackHandler, Easing, PanResponder, Pressable, ScrollView, TextInput, useWindowDimensions, View } from 'react-native'
import { router, usePathname } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { ChevronRight, Gauge, Pin, Plug, Puzzle, Search, Settings, Sparkles, SquarePen } from 'lucide-react-native'
import { useDrawer } from '@/state/drawer'
import { useRemote } from '@/state/remote'
import { useSettings } from '@/state/settings'
import { fonts, useTheme } from '@/theme'
import { BrandMark } from './BrandMark'
import { matchesThread, ThreadRow, useAllThreads } from './ThreadList'
import { Display, IconButton, Label, Txt } from './ui'
export function DrawerOverlay() {
  const { open, setOpen } = useDrawer()
  const { width } = useWindowDimensions()
  const panelW = Math.min(322, width - 68)
  const [x] = useState(() => new Animated.Value(-panelW))
  const [mounted, setMounted] = useState(open)
  // Beim Öffnen sofort einhängen (Anpassung während des Renderns statt im Effekt)
  if (open && !mounted) setMounted(true)

  useEffect(() => {
    Animated.timing(x, { toValue: open ? 0 : -panelW, duration: 240, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start(({ finished }) => {
      if (finished && !open) setMounted(false)
    })
  }, [open, panelW, x])

  useEffect(() => {
    if (!open) return
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setOpen(false)
      return true
    })
    return () => sub.remove()
  }, [open, setOpen])

  const [pan] = useState(() =>
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, g) => g.dx < -12 && Math.abs(g.dy) < Math.abs(g.dx),
      onPanResponderMove: (_, g) => x.setValue(Math.min(0, g.dx)),
      onPanResponderRelease: (_, g) => {
        if (g.dx < -60 || g.vx < -0.5) setOpen(false)
        else Animated.spring(x, { toValue: 0, useNativeDriver: true }).start()
      },
    })
  )

  if (!mounted) return null
  const scrimOpacity = x.interpolate({ inputRange: [-panelW, 0], outputRange: [0, 1] })
  return (
    <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }} pointerEvents={open ? 'auto' : 'none'}>
      <ScrimLayer opacity={scrimOpacity} onPress={() => setOpen(false)} />
      <Animated.View {...pan.panHandlers} style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: panelW, transform: [{ translateX: x }] }} accessibilityViewIsModal>
        <DrawerPanel close={() => setOpen(false)} />
      </Animated.View>
    </View>
  )
}

function ScrimLayer({ opacity, onPress }: { opacity: Animated.AnimatedInterpolation<number>; onPress: () => void }) {
  const { c } = useTheme()
  return (
    <Animated.View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: c.scrim, opacity }}>
      <Pressable style={{ flex: 1 }} onPress={onPress} accessibilityRole="button" accessibilityLabel="Seitenleiste schließen" />
    </Animated.View>
  )
}

/** So viele Threads zeigt die Leiste; der Rest steht unter „Alle Threads“. Bei Suche mehr. */
const RECENT_MAX = 8
const SEARCH_MAX = 40

const LINKS = [
  { href: '/settings/connectors', label: 'Connectors', Icon: Plug },
  { href: '/settings/plugins', label: 'Plugins', Icon: Puzzle },
  { href: '/settings/skills', label: 'Skills', Icon: Sparkles },
  { href: '/settings/usage', label: 'Kontingente', Icon: Gauge },
] as const

function DrawerPanel({ close }: { close: () => void }) {
  const { c } = useTheme()
  const insets = useSafeAreaInsets()
  const pathname = usePathname()
  const { conns, demo } = useRemote()
  const { settings } = useSettings()
  const [q, setQ] = useState('')

  const all = useAllThreads('drawer-threads')
  const needle = q.trim().toLowerCase()
  const matches = all.threads.filter((x) => matchesThread(x, needle))
  const list = matches.slice(0, needle ? SEARCH_MAX : RECENT_MAX)
  // Ohne Suche immer der Weg zur ganzen Liste (mit angepinnten Projekten), bei Suche nur, wenn Treffer fehlen
  const showAll = all.threads.length > 0 && (!needle || matches.length > list.length)

  const go = (href: Parameters<typeof router.navigate>[0]) => {
    close()
    router.navigate(href)
  }

  const online = conns.filter((x) => x.state === 'online').length
  const name = settings.userName.trim()
  const initial = (name[0] ?? 'A').toUpperCase()

  return (
    <View style={{ flex: 1, backgroundColor: c.side, borderRightWidth: 1, borderRightColor: c.line }}>
      <View style={{ paddingTop: insets.top + 8, paddingHorizontal: 16, paddingBottom: 10, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <BrandMark size={24} />
        <Display size={20} weight="semibold" style={{ flex: 1 }}>
          Alraune
        </Display>
        <IconButton label="Neuer Thread" onPress={() => go('/new-thread')} icon={<SquarePen size={20} color={c.ink} strokeWidth={1.8} />} />
      </View>
      <View style={{ paddingHorizontal: 14, paddingBottom: 6 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, height: 42, paddingHorizontal: 12, borderRadius: 21, backgroundColor: c.raised2 }}>
          <Search size={17} color={c.muted} strokeWidth={1.8} />
          <TextInput
            value={q}
            onChangeText={setQ}
            placeholder="Threads suchen"
            placeholderTextColor={c.muted}
            accessibilityLabel="Threads suchen"
            returnKeyType="search"
            style={{ flex: 1, fontFamily: fonts.regular, fontSize: 15, color: c.ink, height: 42 }}
          />
        </View>
      </View>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: 8, paddingBottom: 12 }} keyboardShouldPersistTaps="handled">
        {!needle && all.pinned.length ? (
          <>
            <Label style={{ paddingTop: 12, paddingHorizontal: 14, paddingBottom: 4 }}>Angepinnt</Label>
            {all.pinned.map((p) => (
              <Pressable
                key={`${p.macId}:${p.project.id}`}
                onPress={() => go({ pathname: '/project/[id]', params: { id: p.project.id, mac: p.macId } })}
                accessibilityRole="button"
                accessibilityLabel={`Projekt ${p.project.name}`}
                style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44, paddingHorizontal: 14, borderRadius: 14, backgroundColor: pressed ? c.hover : 'transparent' })}
              >
                <View style={{ width: 10, height: 10, borderRadius: 3, backgroundColor: p.project.color }} />
                <Txt size={15} lines={1} style={{ flex: 1 }}>
                  {p.project.name}
                </Txt>
                <Pin size={14} color={c.muted} strokeWidth={1.8} />
              </Pressable>
            ))}
          </>
        ) : null}
        <Label style={{ paddingTop: 12, paddingHorizontal: 14, paddingBottom: 4 }}>{needle ? 'Treffer' : 'Zuletzt'}</Label>
        {list.map((x) => (
          <ThreadRow
            key={`${x.macId}:${x.thread.id}`}
            x={x}
            active={pathname === `/thread/${x.thread.id}`}
            showDevice={conns.length > 1}
            onPress={() => go({ pathname: '/thread/[id]', params: { id: x.thread.id, mac: x.macId } })}
          />
        ))}
        {!list.length && !all.loading ? (
          <Txt size={13.5} color={c.muted} style={{ paddingHorizontal: 14, paddingTop: 8 }}>
            {needle ? 'Kein Thread gefunden.' : (all.error ?? 'Noch keine Threads.')}
          </Txt>
        ) : null}
        {showAll ? (
          <Pressable
            onPress={() => go('/threads')}
            accessibilityRole="button"
            accessibilityLabel="Alle Threads anzeigen"
            style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, paddingHorizontal: 14, borderRadius: 14, backgroundColor: pressed ? c.hover : 'transparent' })}
          >
            <Txt size={14.5} color={c.text2} style={{ flex: 1 }}>
              {`Alle Threads (${all.threads.length})`}
            </Txt>
            <ChevronRight size={16} color={c.muted} strokeWidth={1.8} />
          </Pressable>
        ) : null}
      </ScrollView>
      <View style={{ borderTopWidth: 1, borderTopColor: c.line, paddingVertical: 6, paddingHorizontal: 8, flexDirection: 'row' }}>
        {LINKS.map(({ href, label, Icon }) => (
          <Pressable
            key={href}
            onPress={() => go(href)}
            accessibilityRole="button"
            accessibilityLabel={label}
            style={({ pressed }) => ({ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 4, minHeight: 54, borderRadius: 12, backgroundColor: pressed ? c.hover : 'transparent' })}
          >
            <Icon size={18} color={c.text2} strokeWidth={1.8} />
            <Txt size={11.5} color={c.text2} lines={1}>
              {label}
            </Txt>
          </Pressable>
        ))}
      </View>
      <Pressable
        onPress={() => go('/settings')}
        accessibilityRole="button"
        accessibilityLabel="Einstellungen öffnen"
        style={({ pressed }) => ({
          paddingTop: 10,
          paddingHorizontal: 16,
          paddingBottom: insets.bottom + 10,
          borderTopWidth: 1,
          borderTopColor: c.line,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 10,
          backgroundColor: pressed ? c.hover : 'transparent',
        })}
      >
        <View style={{ width: 34, height: 34, borderRadius: 17, backgroundColor: c.accent, alignItems: 'center', justifyContent: 'center' }}>
          <Txt size={14} weight="bold" color="#ffffff">
            {initial}
          </Txt>
        </View>
        <View style={{ flex: 1 }}>
          <Txt size={14.5} weight="semibold" lines={1}>
            {name || 'Alraune'}
          </Txt>
          <Txt size={12} color={c.muted} lines={1}>
            {demo ? 'Demo-Modus · Beispieldaten' : `${online} von ${conns.length} Macs online`}
          </Txt>
        </View>
        <Settings size={20} color={c.text2} strokeWidth={1.8} />
      </Pressable>
    </View>
  )
}
