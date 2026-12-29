// All threads across all Macs: search at the top, then pinned projects, then all threads by last change.
import { useState } from 'react'
import { TextInput, View } from 'react-native'
import { router } from 'expo-router'
import { Search } from 'lucide-react-native'
import { SettingsPage } from '@/components/SettingsPage'
import { ProjectRow, useProjectDot } from '@/components/SidebarRows'
import { matchesThread, ThreadRow, type ThreadEntry, useAllThreads } from '@/components/ThreadList'
import { ThreadMenu } from '@/components/ThreadMenu'
import { Label, Loading, Txt } from '@/components/ui'
import { buildSidebar } from '@/lib/sidebar'
import { useRemote } from '@/state/remote'
import { useSidebar } from '@/state/sidebar'
import { fonts, useTheme } from '@/theme'
import { t, tn } from '@/i18n'

export default function AllThreadsScreen() {
  const { c } = useTheme()
  const { conns } = useRemote()
  const all = useAllThreads('all-threads')
  const [q, setQ] = useState('')
  const [picked, setPicked] = useState<ThreadEntry | null>(null)
  const needle = q.trim().toLowerCase()
  const list = all.threads.filter((x) => matchesThread(x, needle))
  const { macs } = useSidebar()
  const pinned = needle ? [] : buildSidebar(macs, () => false).pinned
  const dotOf = useProjectDot(all.threads)
  const multi = conns.length > 1

  return (
    <SettingsPage title={t('All threads')} subtitle={all.threads.length ? tn(all.threads.length, '{count} thread', '{count} threads') : null}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, height: 42, paddingHorizontal: 12, borderRadius: 21, backgroundColor: c.raised2 }}>
        <Search size={17} color={c.muted} strokeWidth={1.8} />
        <TextInput
          value={q}
          onChangeText={setQ}
          placeholder={t('Search threads')}
          placeholderTextColor={c.muted}
          accessibilityLabel={t('Search threads')}
          returnKeyType="search"
          style={{ flex: 1, fontFamily: fonts.regular, fontSize: 15, color: c.ink, height: 42 }}
        />
      </View>

      {pinned.length ? (
        <View style={{ gap: 2 }}>
          <Label style={{ paddingHorizontal: 14, paddingBottom: 4 }}>{t('Pinned')}</Label>
          {pinned.map((p) => (
            <ProjectRow key={`${p.macId}:${p.project.id}`} p={p} dot={dotOf(p)} showDevice={multi} onPress={() => router.push({ pathname: '/project/[id]', params: { id: p.project.id, mac: p.macId } })} />
          ))}
        </View>
      ) : null}

      <View style={{ gap: 2 }}>
        <Label style={{ paddingHorizontal: 14, paddingBottom: 4 }}>{needle ? t('Results') : t('Recently used')}</Label>
        {list.map((x) => (
          <ThreadRow key={`${x.macId}:${x.thread.id}`} x={x} showDevice={multi} onPress={() => router.push({ pathname: '/thread/[id]', params: { id: x.thread.id, mac: x.macId } })} onLongPress={() => setPicked(x)} />
        ))}
        {all.loading && !all.threads.length ? <Loading /> : null}
        {!list.length && !all.loading ? (
          <Txt size={13.5} color={c.muted} style={{ paddingHorizontal: 14, paddingTop: 8 }}>
            {needle ? t('No thread found.') : (all.error ?? t('No threads yet.'))}
          </Txt>
        ) : null}
      </View>
      <ThreadMenu target={picked && { thread: picked.thread, macId: picked.macId }} onClose={() => setPicked(null)} />
    </SettingsPage>
  )
}
