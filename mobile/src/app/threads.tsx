// Alle Threads über alle Macs: Suche oben, dann angepinnte Projekte, dann alle Threads nach letzter Änderung.
import { useState } from 'react'
import { Pressable, TextInput, View } from 'react-native'
import { router } from 'expo-router'
import { Pin, Search } from 'lucide-react-native'
import { SettingsPage } from '@/components/SettingsPage'
import { matchesThread, ThreadRow, useAllThreads } from '@/components/ThreadList'
import { Label, Loading, Txt } from '@/components/ui'
import { useRemote } from '@/state/remote'
import { fonts, useTheme } from '@/theme'

export default function AllThreadsScreen() {
  const { c } = useTheme()
  const { conns } = useRemote()
  const all = useAllThreads('all-threads')
  const [q, setQ] = useState('')
  const needle = q.trim().toLowerCase()
  const list = all.threads.filter((x) => matchesThread(x, needle))
  const pinned = needle ? [] : all.pinned
  const multi = conns.length > 1

  return (
    <SettingsPage title="Alle Threads" subtitle={all.threads.length ? `${all.threads.length} Threads` : null}>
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

      {pinned.length ? (
        <View style={{ gap: 2 }}>
          <Label style={{ paddingHorizontal: 14, paddingBottom: 4 }}>Angepinnt</Label>
          {pinned.map((p) => (
            <Pressable
              key={`${p.macId}:${p.project.id}`}
              onPress={() => router.push({ pathname: '/project/[id]', params: { id: p.project.id, mac: p.macId } })}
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
        </View>
      ) : null}

      <View style={{ gap: 2 }}>
        <Label style={{ paddingHorizontal: 14, paddingBottom: 4 }}>{needle ? 'Treffer' : 'Zuletzt verwendet'}</Label>
        {list.map((x) => (
          <ThreadRow key={`${x.macId}:${x.thread.id}`} x={x} showDevice={multi} onPress={() => router.push({ pathname: '/thread/[id]', params: { id: x.thread.id, mac: x.macId } })} />
        ))}
        {all.loading && !all.threads.length ? <Loading /> : null}
        {!list.length && !all.loading ? (
          <Txt size={13.5} color={c.muted} style={{ paddingHorizontal: 14, paddingTop: 8 }}>
            {needle ? 'Kein Thread gefunden.' : (all.error ?? 'Noch keine Threads.')}
          </Txt>
        ) : null}
      </View>
    </SettingsPage>
  )
}
