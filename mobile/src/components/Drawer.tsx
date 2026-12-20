// Seitenleiste wie in der Claude-iOS-App, schlank: Suche, darunter die letzten Threads über alle Projekte und Macs
// (Titel, Projekt klein darunter, Status-Punkt), unten die Profilzeile mit Einstellungen. Navigation macht die
// Tab-Leiste. Eigenes Overlay-Panel von links über dem Stack; Wischen nach links oder Tippen daneben schließt.
import { useEffect, useState } from 'react'
import { Animated, BackHandler, Easing, PanResponder, Pressable, ScrollView, TextInput, useWindowDimensions, View } from 'react-native'
import { router, usePathname } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Search, Settings, SquarePen } from 'lucide-react-native'
import type { Thread } from '@/api/contract'
import { relTime, statusDot } from '@/lib/format'
import { useMacsData } from '@/state/data'
import { useDrawer } from '@/state/drawer'
import { useRemote } from '@/state/remote'
import { useSettings } from '@/state/settings'
import { fonts, useTheme } from '@/theme'
import { BrandMark } from './BrandMark'
import { Display, Dot, IconButton, Label, Txt } from './ui'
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

interface RecentThread {
  thread: Thread
  project: string
  macId: string
  deviceName: string
}

const RECENT_MAX = 40

function DrawerPanel({ close }: { close: () => void }) {
  const { c } = useTheme()
  const insets = useSafeAreaInsets()
  const pathname = usePathname()
  const { conns, demo } = useRemote()
  const { settings } = useSettings()
  const [q, setQ] = useState('')

  // Threads aller freien Projekte je Mac; gesperrte Projekte laufen auf einem anderen Mac und kommen von dort
  const recent = useMacsData<RecentThread[]>(
    'drawer-threads',
    async (t, conn) => {
      const ps = (await t.call('projects.list')).filter((p) => !p.archived && !p.lockedByDevice)
      const lists = await Promise.all(ps.map(async (p) => (await t.call('threads.list', p.id)).map((thread) => ({ thread, project: p.name, macId: conn.mac.id, deviceName: conn.mac.name }))))
      return lists.flat()
    },
    (e) => e.type === 'thread.updated' || e.type === 'projects.changed'
  )

  const needle = q.trim().toLowerCase()
  const list = recent.results
    .flatMap((r) => r.data ?? [])
    .filter((x) => !needle || x.thread.title.toLowerCase().includes(needle) || x.project.toLowerCase().includes(needle))
    .sort((a, b) => b.thread.updatedAt.localeCompare(a.thread.updatedAt))
    .slice(0, RECENT_MAX)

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
      <Label style={{ paddingTop: 12, paddingHorizontal: 22, paddingBottom: 4 }}>Zuletzt</Label>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: 8, paddingBottom: 12 }} keyboardShouldPersistTaps="handled">
        {list.map((x) => {
          const active = pathname === `/thread/${x.thread.id}`
          return (
            <Pressable
              key={`${x.macId}:${x.thread.id}`}
              onPress={() => go({ pathname: '/thread/[id]', params: { id: x.thread.id, mac: x.macId } })}
              accessibilityRole="button"
              accessibilityLabel={`${x.thread.title}, ${x.project}`}
              accessibilityState={{ selected: active }}
              style={({ pressed }) => ({
                flexDirection: 'row',
                alignItems: 'center',
                gap: 10,
                minHeight: 52,
                paddingVertical: 7,
                paddingHorizontal: 14,
                borderRadius: 14,
                backgroundColor: active ? c.raised2 : pressed ? c.hover : 'transparent',
              })}
            >
              <View style={{ flex: 1, minWidth: 0 }}>
                <Txt size={15} weight={x.thread.unread ? 'semibold' : 'regular'} lines={1}>
                  {x.thread.title}
                </Txt>
                <Txt size={12.5} color={c.muted} lines={1}>
                  {[x.project, conns.length > 1 ? x.deviceName : null, relTime(x.thread.updatedAt)].filter(Boolean).join(' · ')}
                </Txt>
              </View>
              <Dot kind={statusDot(x.thread.status)} size={7} />
            </Pressable>
          )
        })}
        {!list.length && !recent.loading ? (
          <Txt size={13.5} color={c.muted} style={{ paddingHorizontal: 14, paddingTop: 8 }}>
            {needle ? 'Kein Thread gefunden.' : (recent.results.find((r) => r.error)?.error ?? 'Noch keine Threads.')}
          </Txt>
        ) : null}
      </ScrollView>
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
