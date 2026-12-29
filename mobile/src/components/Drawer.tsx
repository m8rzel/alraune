// Sidebar with the groups of the desktop in the same order: Runa, interrupted threads, projects with a task, pinned, chats,
// recent items (rules: lib/sidebar.ts). Only here: the latest threads across all projects, a search, at the bottom links (connectors, plugins, skills, quotas) and the profile row.
// Custom overlay panel from the left above the stack; swiping left or tapping beside it closes it.
import { useEffect, useState } from 'react'
import { Animated, BackHandler, Easing, PanResponder, Pressable, ScrollView, TextInput, useWindowDimensions, View } from 'react-native'
import { router, usePathname } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { ChevronRight, Gauge, Plug, Puzzle, Search, Settings, Sparkles, SquarePen } from 'lucide-react-native'
import { buildSidebar, type ArtifactRef, type ProjectRef } from '@/lib/sidebar'
import { CHAT_ROWS } from '@/lib/sidebarOrder'
import { useStableOrder } from '@/lib/stableOrder'
import { useDrawer } from '@/state/drawer'
import { useRemote } from '@/state/remote'
import { useSettings } from '@/state/settings'
import { useSidebar } from '@/state/sidebar'
import { fonts, useTheme } from '@/theme'
import { BrandMark } from './BrandMark'
import { ArtifactRow, InterruptedNotice, ProjectRow, useProjectDot } from './SidebarRows'
import { matchesThread, ThreadRow, useAllThreads, type ThreadEntry } from './ThreadList'
import { ThreadMenu } from './ThreadMenu'
import { RunaAvatar } from './runa/RunaFigure'
import { Display, IconButton, Label, Txt } from './ui'
import { t } from '@/i18n'
export function DrawerOverlay() {
  const { open, setOpen } = useDrawer()
  const { width } = useWindowDimensions()
  const panelW = Math.min(322, width - 68)
  const [x] = useState(() => new Animated.Value(-panelW))
  const [mounted, setMounted] = useState(open)
  // Mount immediately on opening (adjustment during render instead of in an effect)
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
      <Pressable style={{ flex: 1 }} onPress={onPress} accessibilityRole="button" accessibilityLabel={t('Close sidebar')} />
    </Animated.View>
  )
}

/** This many threads are shown in the sidebar; the rest is under "All threads". More when searching. */
const THREADS_MAX = 8
const SEARCH_MAX = 40

const LINKS = [
  { href: '/settings/connectors', label: 'Connectors', Icon: Plug },
  { href: '/settings/plugins', label: 'Plugins', Icon: Puzzle },
  { href: '/settings/skills', label: 'Skills', Icon: Sparkles },
  { href: '/settings/usage', label: 'Limits', Icon: Gauge },
] as const

function GroupLabel({ text }: { text: string }) {
  return <Label style={{ paddingTop: 12, paddingHorizontal: 14, paddingBottom: 4 }}>{text}</Label>
}

/** Last row of a group: opens the full list. */
function MoreRow({ text, label, onPress }: { text: string; label: string; onPress: () => void }) {
  const { c } = useTheme()
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, paddingHorizontal: 14, borderRadius: 14, backgroundColor: pressed ? c.hover : 'transparent' })}
    >
      <Txt size={14.5} color={c.text2} style={{ flex: 1 }}>
        {text}
      </Txt>
      <ChevronRight size={16} color={c.muted} strokeWidth={1.8} />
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
  const [picked, setPicked] = useState<ThreadEntry | null>(null)

  const all = useAllThreads('drawer-threads')
  const side = useSidebar()
  const groups = buildSidebar(side.macs, (p) => !!side.runa[p.macId]?.mandates.some((m) => m.projectId === p.project.id))
  const dotOf = useProjectDot(all.threads)
  // Working projects keep their places among themselves, as on the desktop
  const recent = useStableOrder(
    groups.recent,
    (x) => (x.kind === 'project' ? `p:${x.item.project.id}` : `a:${x.item.artifact.key}`),
    (x) => x.kind === 'project' && dotOf(x.item) === 'busy'
  )
  const tasked = useStableOrder(groups.tasked, (p) => p.project.id, (p) => dotOf(p) === 'busy')
  const needle = q.trim().toLowerCase()
  const matches = all.threads.filter((x) => matchesThread(x, needle))
  // A search goes through everything in one list
  const list = needle ? matches.slice(0, SEARCH_MAX) : matches.filter((x) => !x.chat).slice(0, THREADS_MAX)
  const allChats = needle ? [] : all.threads.filter((x) => x.chat)
  // Without a search always the way to the full list (with pinned projects), when searching only if hits are missing
  const showAll = all.threads.length > 0 && (!needle || matches.length > list.length)

  const go = (href: Parameters<typeof router.navigate>[0]) => {
    close()
    router.navigate(href)
  }

  const row = (x: ThreadEntry, hideProject = false) => (
    <ThreadRow
      key={`${x.macId}:${x.thread.id}`}
      x={x}
      active={pathname === `/thread/${x.thread.id}`}
      hideProject={hideProject}
      showDevice={conns.length > 1}
      onPress={() => go({ pathname: '/thread/[id]', params: { id: x.thread.id, mac: x.macId } })}
      onLongPress={() => setPicked(x)}
    />
  )

  const projectRow = (p: ProjectRef) => (
    <ProjectRow
      key={`p:${p.project.id}`}
      p={p}
      dot={dotOf(p)}
      active={pathname === `/project/${p.project.id}`}
      showDevice={conns.length > 1}
      onPress={() => go({ pathname: '/project/[id]', params: { id: p.project.id, mac: p.macId } })}
    />
  )
  const artifactRow = (r: ArtifactRef) => (
    <ArtifactRow key={`a:${r.artifact.key}`} r={r} onPress={() => go({ pathname: '/artifact/[id]', params: { id: r.artifact.key, mac: r.macId, project: r.artifact.projectId } })} />
  )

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
        <IconButton label={t('New thread')} onPress={() => go('/new-thread')} icon={<SquarePen size={20} color={c.ink} strokeWidth={1.8} />} />
      </View>
      <View style={{ paddingHorizontal: 14, paddingBottom: 6 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, height: 42, paddingHorizontal: 12, borderRadius: 21, backgroundColor: c.raised2 }}>
          <Search size={17} color={c.muted} strokeWidth={1.8} />
          <TextInput
            value={q}
            onChangeText={setQ}
            placeholder={t('Search chats and threads')}
            placeholderTextColor={c.muted}
            accessibilityLabel={t('Search chats and threads')}
            returnKeyType="search"
            style={{ flex: 1, fontFamily: fonts.regular, fontSize: 15, color: c.ink, height: 42 }}
          />
        </View>
      </View>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: 8, paddingBottom: 12 }} keyboardShouldPersistTaps="handled">
        {needle ? null : (
          <Pressable
            onPress={() => go('/runa')}
            accessibilityRole="button"
            accessibilityLabel="Runa"
            style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48, paddingHorizontal: 12, borderRadius: 14, backgroundColor: pathname === '/runa' ? c.raised2 : pressed ? c.hover : 'transparent' })}
          >
            <RunaAvatar size={30} />
            <Txt size={15} weight="medium">
              Runa
            </Txt>
          </Pressable>
        )}
        {needle ? null : <InterruptedNotice onOpen={(id, mac) => go({ pathname: '/thread/[id]', params: { id, mac } })} />}
        {!needle && groups.tasked.length ? (
          <>
            <GroupLabel text={t('Projects with a task')} />
            {tasked.map(projectRow)}
          </>
        ) : null}
        {!needle && groups.pinned.length + groups.pinnedArtifacts.length ? (
          <>
            <GroupLabel text={t('Pinned')} />
            {groups.pinned.map(projectRow)}
            {groups.pinnedArtifacts.map(artifactRow)}
          </>
        ) : null}
        {allChats.length ? (
          <>
            <GroupLabel text={t('Chats')} />
            {allChats.slice(0, CHAT_ROWS).map((x) => row(x, true))}
            {allChats.length > CHAT_ROWS ? <MoreRow text={t('All chats ({count})', { count: allChats.length })} label={t('Show all chats')} onPress={() => go('/chats')} /> : null}
          </>
        ) : null}
        {!needle && recent.length ? (
          <>
            <GroupLabel text={t('Recent items')} />
            {recent.map((x) => (x.kind === 'project' ? projectRow(x.item) : artifactRow(x.item)))}
            {groups.more ? <MoreRow text={t('All projects')} label={t('All projects')} onPress={() => go('/projects')} /> : null}
          </>
        ) : null}
        <GroupLabel text={needle ? t('Results') : t('Threads')} />
        {list.map((x) => row(x))}
        {!list.length && !all.loading ? (
          <Txt size={13.5} color={c.muted} style={{ paddingHorizontal: 14, paddingTop: 8 }}>
            {needle ? t('No thread found.') : (all.error ?? t('No threads yet.'))}
          </Txt>
        ) : null}
        {showAll ? (
          <MoreRow text={t('All threads ({count})', { count: all.threads.length })} label={t('Show all threads')} onPress={() => go('/threads')} />
        ) : null}
      </ScrollView>
      <ThreadMenu target={picked && { thread: picked.thread, macId: picked.macId }} onClose={() => setPicked(null)} />
      <View style={{ borderTopWidth: 1, borderTopColor: c.line, paddingVertical: 6, paddingHorizontal: 8, flexDirection: 'row' }}>
        {LINKS.map(({ href, label, Icon }) => (
          <Pressable
            key={href}
            onPress={() => go(href)}
            accessibilityRole="button"
            accessibilityLabel={t(label)}
            style={({ pressed }) => ({ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 4, minHeight: 54, borderRadius: 12, backgroundColor: pressed ? c.hover : 'transparent' })}
          >
            <Icon size={18} color={c.text2} strokeWidth={1.8} />
            <Txt size={11.5} color={c.text2} lines={1}>
              {t(label)}
            </Txt>
          </Pressable>
        ))}
      </View>
      <Pressable
        onPress={() => go('/settings')}
        accessibilityRole="button"
        accessibilityLabel={t('Open settings')}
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
            {demo ? t('Demo mode · sample data') : t('{online} of {total} Macs online', { online, total: conns.length })}
          </Txt>
        </View>
        <Settings size={20} color={c.text2} strokeWidth={1.8} />
      </Pressable>
    </View>
  )
}
