// Seitenleiste (Drawer.dc.html): Marke, Suche, Navigation, Geräte, Projekte, Fußzeile mit Einstellungen.
// Eigenes Overlay-Panel von links über dem Stack, Wischen nach links oder Tippen auf die Fläche daneben schließt.
import { useEffect, useState, type ReactNode } from 'react'
import { Animated, BackHandler, Easing, PanResponder, Pressable, ScrollView, TextInput, useWindowDimensions, View } from 'react-native'
import { router, usePathname } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { BookOpen, Clock, Folder, House, Laptop, Monitor, Search, SlidersHorizontal, SquarePen, Users } from 'lucide-react-native'
import type { Project, RemoteStatus } from '@/api/contract'
import { needsYou } from '@/lib/format'
import { mergeProjects } from '@/state/aggregate'
import { useMacsData } from '@/state/data'
import { useDrawer } from '@/state/drawer'
import { useRemote } from '@/state/remote'
import { useSettings } from '@/state/settings'
import { fonts, useTheme } from '@/theme'
import { BrandMark } from './BrandMark'
import { Display, Dot, IconButton, Label, Tag, Txt } from './ui'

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

function NavItem({ icon, label, onPress, active, right, hint, small }: { icon?: ReactNode; label: string; onPress?: () => void; active?: boolean; right?: ReactNode; hint?: string; small?: boolean }) {
  const { c } = useTheme()
  const disabled = !!hint
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || !onPress}
      accessibilityRole="button"
      accessibilityLabel={hint ? `${label}, ${hint}` : label}
      accessibilityState={{ selected: !!active, disabled }}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: 14,
        height: 46,
        paddingHorizontal: 12,
        borderRadius: 12,
        backgroundColor: active ? c.raised2 : pressed ? c.hover : 'transparent',
        opacity: disabled ? 0.45 : 1,
      })}
    >
      {icon}
      <Txt size={small ? 14.5 : 15.5} weight={small && !icon ? 'regular' : 'medium'} lines={1} style={{ flex: 1 }}>
        {label}
      </Txt>
      {hint ? (
        <Txt size={12} color={c.muted}>
          {hint}
        </Txt>
      ) : (
        right
      )}
    </Pressable>
  )
}

function DrawerPanel({ close }: { close: () => void }) {
  const { c } = useTheme()
  const insets = useSafeAreaInsets()
  const pathname = usePathname()
  const { conns, demo } = useRemote()
  const { settings } = useSettings()
  const [q, setQ] = useState('')

  const projects = useMacsData<Project[]>('drawer-projects', (t) => t.call('projects.list'), (e) => e.type === 'projects.changed' || e.type === 'project.updated')
  const status = useMacsData<RemoteStatus>('drawer-status', (t) => t.call('remote.status'), (e) => e.type === 'thread.updated')

  const waiting = new Set(status.results.flatMap((r) => (r.data?.activeThreads ?? []).filter((t) => needsYou(t.status)).map((t) => t.projectId)))
  const list = mergeProjects(projects.results).filter((p) => !q.trim() || p.project.name.toLowerCase().includes(q.trim().toLowerCase()))

  const go = (href: Parameters<typeof router.navigate>[0]) => {
    close()
    router.navigate(href)
  }

  const online = conns.filter((x) => x.state === 'online').length
  const initial = (settings.userName.trim()[0] ?? 'A').toUpperCase()

  return (
    <View style={{ flex: 1, backgroundColor: c.bg, borderRightWidth: 1, borderRightColor: c.line }}>
      <View style={{ paddingTop: insets.top + 8, paddingHorizontal: 16, paddingBottom: 10, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <BrandMark size={26} />
        <Display size={21} weight="semibold" style={{ flex: 1 }}>
          Alraune
        </Display>
        <IconButton label="Neuer Thread" onPress={() => go('/new-thread')} icon={<SquarePen size={20} color={c.ink} strokeWidth={1.8} />} />
      </View>
      <View style={{ paddingHorizontal: 16, paddingBottom: 8 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, height: 40, paddingHorizontal: 12, borderRadius: 12, backgroundColor: c.raised2 }}>
          <Search size={17} color={c.muted} strokeWidth={1.8} />
          <TextInput
            value={q}
            onChangeText={setQ}
            placeholder="Projekte suchen"
            placeholderTextColor={c.muted}
            accessibilityLabel="Projekte suchen"
            style={{ flex: 1, fontFamily: fonts.regular, fontSize: 15, color: c.ink, height: 40 }}
          />
        </View>
      </View>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: 8, paddingVertical: 4, gap: 2 }}>
        <NavItem icon={<House size={20} color={c.ink} strokeWidth={1.8} />} label="Start" active={pathname === '/'} onPress={() => go('/')} />
        <NavItem icon={<Folder size={20} color={c.ink} strokeWidth={1.8} />} label="Projekte" active={pathname === '/projects'} onPress={() => go('/projects')} />
        <NavItem icon={<BookOpen size={20} color={c.ink} strokeWidth={1.8} />} label="Bibliothek" active={pathname === '/library'} onPress={() => go('/library')} />
        <NavItem icon={<Users size={20} color={c.ink} strokeWidth={1.8} />} label="Geteilt" hint="kommt später" />
        <NavItem icon={<Clock size={20} color={c.ink} strokeWidth={1.8} />} label="Zeitplan" hint="kommt später" />

        <View style={{ flexDirection: 'row', alignItems: 'center', paddingTop: 18, paddingHorizontal: 12, paddingBottom: 6 }}>
          <Label style={{ flex: 1 }}>Geräte</Label>
          <Pressable onPress={() => go('/devices')} accessibilityRole="link" hitSlop={12}>
            <Txt size={13} color={c.link}>
              Verwalten
            </Txt>
          </Pressable>
        </View>
        {conns.map((cn) => {
          const st = status.results.find((r) => r.conn.mac.id === cn.mac.id)?.data
          const running = st?.runningThreads ?? 0
          const Icon = /book|air/i.test(cn.mac.name) ? Laptop : Monitor
          return (
            <NavItem
              key={cn.mac.id}
              small
              icon={<Icon size={19} color={c.ink} strokeWidth={1.8} />}
              label={cn.mac.name}
              active={pathname === `/device/${cn.mac.id}`}
              onPress={() => go({ pathname: '/device/[mac]', params: { mac: cn.mac.id } })}
              right={
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <Txt size={12} color={c.muted}>
                    {cn.state === 'online' ? (running ? `${running} ${running === 1 ? 'läuft' : 'laufen'}` : 'frei') : cn.state === 'connecting' ? 'verbinde …' : 'offline'}
                  </Txt>
                  <Dot kind={cn.state === 'online' ? 'run' : cn.state === 'connecting' ? 'wait' : 'off'} />
                </View>
              }
            />
          )
        })}

        <Label style={{ paddingTop: 18, paddingHorizontal: 12, paddingBottom: 6 }}>Projekte</Label>
        {list.map((p) => (
          <NavItem
            key={`${p.macId}:${p.project.id}`}
            small
            label={p.project.name}
            active={pathname === `/project/${p.project.id}`}
            onPress={() => go({ pathname: '/project/[id]', params: { id: p.project.id, mac: p.macId } })}
            right={
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                {conns.length > 1 ? (
                  <Txt size={12} color={c.muted}>
                    {p.deviceName}
                  </Txt>
                ) : null}
                {waiting.has(p.project.id) ? <Dot kind="wait" /> : null}
              </View>
            }
          />
        ))}
        {!list.length && !projects.loading ? (
          <Txt size={13} color={c.muted} style={{ paddingHorizontal: 12 }}>
            {q ? 'Kein Projekt gefunden.' : 'Noch keine Projekte.'}
          </Txt>
        ) : null}
      </ScrollView>
      <View style={{ paddingTop: 10, paddingHorizontal: 16, paddingBottom: insets.bottom + 10, borderTopWidth: 1, borderTopColor: c.line, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <View style={{ width: 34, height: 34, borderRadius: 17, backgroundColor: c.accent, alignItems: 'center', justifyContent: 'center' }}>
          <Txt size={14} weight="bold" color="#ffffff">
            {initial}
          </Txt>
        </View>
        <View style={{ flex: 1 }}>
          <Txt size={14.5} weight="semibold" lines={1}>
            {settings.userName.trim() || 'Alraune'}
          </Txt>
          <Txt size={12} color={c.muted} lines={1}>
            {demo ? 'Demo-Modus · Beispieldaten' : `Tailnet direkt · ${online} von ${conns.length} Macs`}
          </Txt>
        </View>
        {demo ? <Tag variant="warn">Demo</Tag> : null}
        <IconButton label="Einstellungen" onPress={() => go('/settings')} icon={<SlidersHorizontal size={20} color={c.ink} strokeWidth={1.8} />} />
      </View>
    </View>
  )
}
