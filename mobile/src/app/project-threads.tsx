// Threads of a project, opened from the coordinator chat (list button at the top right), laid out like in Claude:
// artifact previews in a row at the top, then the desktop's groups (lib/sidebarOrder.ts), collapsible.
import { useState } from 'react'
import { Pressable, ScrollView, TextInput, View } from 'react-native'
import { router, useLocalSearchParams } from 'expo-router'
import { ChevronDown, ChevronRight, CircleDashed, Copy, Search, X } from 'lucide-react-native'
import type { Artifact, Thread } from '@/api/contract'
import { THREAD_STATUS_LABELS } from '@/api/contract'
import { ArtifactCard } from '@/components/ArtifactThumb'
import { ProjectIcon } from '@/components/ProjectIcon'
import { FloatButton, Header, Screen } from '@/components/Screen'
import { ThreadMenu } from '@/components/ThreadMenu'
import { Display, Dot, Empty, HarnessBadge, Loading, Notice, Txt } from '@/components/ui'
import { needsYou, relTime, threadDot } from '@/lib/format'
import { GROUP_ORDER, STATUS_GROUP, type StatusGroup } from '@/lib/sidebarOrder'
import { useStableOrder } from '@/lib/stableOrder'
import { useMacData } from '@/state/data'
import { useSidebar } from '@/state/sidebar'
import { fonts, useTheme } from '@/theme'
import { t, tn } from '@/i18n'

const GROUP_LABELS: Record<StatusGroup, string> = { needs: 'Needs you', running: 'In progress', review: 'Ready for review', reminder: 'Reminder set', done: 'Resolved' }

export default function ProjectThreadsScreen() {
  const { c } = useTheme()
  const { id, mac } = useLocalSearchParams<{ id: string; mac: string }>()
  const threads = useMacData<Thread[]>(mac, `threads:${id}`, (tr) => tr.call('threads.list', id), (e) => e.type === 'thread.updated' && e.projectId === id)
  const artifacts = useMacData<Artifact[]>(mac, `artifacts:${id}`, (tr) => tr.call('artifacts.list', id), (e) => e.type === 'chat.changed' && e.projectId === id)
  const project = useSidebar().macs.find((m) => m.macId === mac)?.projects.find((p) => p.id === id)
  const [searching, setSearching] = useState(false)
  const [q, setQ] = useState('')
  const [picked, setPicked] = useState<Thread | null>(null)
  const [closed, setClosed] = useState<Record<string, boolean>>({ reminder: true, done: true })
  const toggle = (k: string) => setClosed((prev) => ({ ...prev, [k]: !prev[k] }))

  const needle = q.trim().toLowerCase()
  const list = useStableOrder(
    [...(threads.data ?? [])].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    (th) => th.id,
    (th) => th.status === 'running' || th.status === 'queued'
  ).filter((th) => !needle || th.title.toLowerCase().includes(needle) || (th.stepText ?? '').toLowerCase().includes(needle))
  const arts = [...(artifacts.data ?? [])].filter((a) => !needle || a.title.toLowerCase().includes(needle)).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const artCount = (threadId: string) => (artifacts.data ?? []).filter((a) => a.threadId === threadId).length

  const openThread = (th: Thread) => router.push({ pathname: '/thread/[id]', params: { id: th.id, mac } })
  const openArtifact = (a: Artifact) => router.push({ pathname: '/artifact/[id]', params: { id: a.id, mac, project: id } })

  return (
    <Screen
      gap={20}
      header={
        <Header
          nav="back"
          title={project?.name}
          icon={project ? <ProjectIcon macId={mac} id={id} name={project.name} color={project.color} size={20} /> : null}
          right={
            <FloatButton
              icon={searching ? <X size={19} color={c.ink} strokeWidth={1.9} /> : <Search size={19} color={c.ink} strokeWidth={1.9} />}
              label={searching ? t('Close search') : t('Search threads')}
              onPress={() => {
                if (searching) setQ('')
                setSearching(!searching)
              }}
            />
          }
        />
      }
    >
      <Display size={32}>{t('Threads')}</Display>

      {searching ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, height: 42, paddingHorizontal: 12, borderRadius: 21, backgroundColor: c.raised2 }}>
          <Search size={17} color={c.muted} strokeWidth={1.8} />
          <TextInput
            autoFocus
            value={q}
            onChangeText={setQ}
            placeholder={t('Search threads')}
            placeholderTextColor={c.muted}
            accessibilityLabel={t('Search threads')}
            returnKeyType="search"
            style={{ flex: 1, fontFamily: fonts.regular, fontSize: 15, color: c.ink, height: 42 }}
          />
        </View>
      ) : null}

      {threads.error && !threads.data ? <Notice tone="error" text={threads.error} action={t('Retry')} onAction={() => void threads.reload()} /> : null}

      {artifacts.error && !artifacts.data ? <Notice tone="error" text={artifacts.error} action={t('Retry')} onAction={() => void artifacts.reload()} /> : null}

      {arts.length ? (
        <View style={{ gap: 10 }}>
          <GroupHeader label={t('Artifacts')} open={!closed.artifacts} onPress={() => toggle('artifacts')} />
          {!closed.artifacts ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginHorizontal: -20 }} contentContainerStyle={{ gap: 12, paddingHorizontal: 20 }}>
              {arts.map((a) => (
                <View key={a.id} style={{ width: 250 }}>
                  <ArtifactCard title={a.title} kind={a.kind} meta={relTime(a.createdAt)} previewHeight={120} macId={mac} artifactId={a.id} version={a.version} onPress={() => openArtifact(a)} />
                </View>
              ))}
            </ScrollView>
          ) : null}
        </View>
      ) : null}

      {GROUP_ORDER.map((g) => {
        const items = list.filter((th) => (STATUS_GROUP[th.status] ?? 'running') === g)
        if (!items.length) return null
        return (
          <View key={g} style={{ gap: 4 }}>
            <GroupHeader label={`${t(GROUP_LABELS[g])} · ${items.length}`} open={!closed[g] || !!needle} onPress={() => toggle(g)} />
            {!closed[g] || needle ? items.map((th) => <ThreadItem key={th.id} th={th} artifacts={artCount(th.id)} onPress={() => openThread(th)} onLongPress={() => setPicked(th)} />) : null}
          </View>
        )
      })}

      {threads.loading && !threads.data ? <Loading /> : null}
      {threads.data && !list.length && !arts.length ? <Empty text={needle ? t('No thread found.') : t('No threads in this project yet.')} /> : null}
      <ThreadMenu target={picked && { thread: picked, macId: mac }} onClose={() => setPicked(null)} />
    </Screen>
  )
}

function GroupHeader({ label, open, onPress }: { label: string; open: boolean; onPress: () => void }) {
  const { c } = useTheme()
  const Icon = open ? ChevronDown : ChevronRight
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityLabel={label} hitSlop={6} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', paddingVertical: 4 }}>
      <Txt size={17} color={c.muted}>
        {label}
      </Txt>
      <Icon size={17} color={c.muted} strokeWidth={1.9} />
    </Pressable>
  )
}

function ThreadItem({ th, artifacts, onPress, onLongPress }: { th: Thread; artifacts: number; onPress: () => void; onLongPress: () => void }) {
  const { c } = useTheme()
  const dot = threadDot(th)
  const line = th.stepText || t(THREAD_STATUS_LABELS[th.status])
  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      accessibilityHint={t('Long press for more options')}
      accessibilityRole="button"
      accessibilityLabel={[th.title, th.unread ? t('unread') : null, t(THREAD_STATUS_LABELS[th.status]), relTime(th.updatedAt), artifacts ? tn(artifacts, '{count} artifact', '{count} artifacts') : null].filter(Boolean).join(', ')}
      style={({ pressed }) => ({ flexDirection: 'row', gap: 12, paddingVertical: 10, opacity: pressed ? 0.6 : 1 })}
    >
      <View style={{ width: 22, height: 24, alignItems: 'center', justifyContent: 'center' }}>
        {dot === 'none' ? <CircleDashed size={18} color={c.muted} strokeWidth={1.8} /> : <Dot kind={dot} size={10} />}
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Txt size={17} weight={needsYou(th.status) ? 'semibold' : 'regular'} lines={1} style={{ flex: 1 }}>
            {th.title}
          </Txt>
          <HarnessBadge harness={th.harness} size={18} />
          <Txt size={14} color={c.muted}>
            {relTime(th.updatedAt)}
          </Txt>
        </View>
        <Txt size={15} color={c.muted} lines={1}>
          {line}
        </Txt>
        {artifacts ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', marginTop: 4, paddingHorizontal: 10, height: 28, borderRadius: 14, backgroundColor: c.raised2 }}>
            <Copy size={14} color={c.muted} strokeWidth={1.8} />
            <Txt size={13} color={c.muted}>
              {tn(artifacts, '{count} artifact', '{count} artifacts')}
            </Txt>
          </View>
        ) : null}
      </View>
    </Pressable>
  )
}
