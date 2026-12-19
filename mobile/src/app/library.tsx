// Bibliothek (Library.dc.html): Artefakte aller Projekte auf allen Macs, filterbar nach Art.
import { useState } from 'react'
import { Pressable, ScrollView, View } from 'react-native'
import { router } from 'expo-router'
import type { Artifact } from '@/api/contract'
import { ArtifactThumb, KIND_LABEL } from '@/components/ArtifactThumb'
import { DrawerButton, Screen, TopBar } from '@/components/Screen'
import { Chip, Empty, Loading, Txt } from '@/components/ui'
import { relTime } from '@/lib/format'
import { useMacsData } from '@/state/data'
import { useTheme } from '@/theme'

type Filter = 'all' | 'html' | 'markdown' | 'image' | 'file'
const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: 'Alle' },
  { id: 'html', label: 'Artefakte' },
  { id: 'markdown', label: 'Dokumente' },
  { id: 'image', label: 'Bilder' },
  { id: 'file', label: 'Dateien' },
]
interface Item {
  a: Artifact
  project: string
  macId: string
}

export default function Library() {
  const { c } = useTheme()
  const [filter, setFilter] = useState<Filter>('all')
  const data = useMacsData<Item[]>(
    'library',
    async (t, conn) => {
      const ps = (await t.call('projects.list')).filter((p) => !p.archived && !p.lockedByDevice)
      const lists = await Promise.all(ps.map(async (p) => (await t.call('artifacts.list', p.id)).map((a) => ({ a, project: p.name, macId: conn.mac.id }))))
      return lists.flat()
    },
    (e) => e.type === 'projects.changed' || e.type === 'message.created'
  )
  const items = data.results
    .flatMap((r) => r.data ?? [])
    .filter((x) => filter === 'all' || x.a.kind === filter || (filter === 'file' && x.a.kind === 'link'))
    .sort((a, b) => b.a.createdAt.localeCompare(a.a.createdAt))
  const err = data.results.find((r) => r.error)?.error

  return (
    <Screen
      gap={14}
      top={
        <>
          <TopBar left={<DrawerButton />} title="Bibliothek" />
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 12, gap: 8 }}>
            {FILTERS.map((f) => (
              <Chip key={f.id} variant={filter === f.id ? 'on' : 'default'} onPress={() => setFilter(f.id)}>
                {f.label}
              </Chip>
            ))}
          </ScrollView>
        </>
      }
    >
      {data.loading && !items.length ? <Loading /> : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
        {items.map(({ a, project, macId }) => (
          <Pressable
            key={`${macId}:${a.id}`}
            onPress={() => router.push({ pathname: '/artifact/[id]', params: { id: a.id, mac: macId, project: a.projectId } })}
            accessibilityRole="button"
            accessibilityLabel={`${a.title} öffnen`}
            style={({ pressed }) => ({ width: '47.5%', gap: 8, opacity: pressed ? 0.7 : 1 })}
          >
            <ArtifactThumb kind={a.kind} />
            <View>
              <Txt size={14} weight="semibold" lines={1}>
                {a.title}
              </Txt>
              <Txt size={12} color={c.muted} lines={1}>
                {`${KIND_LABEL[a.kind]} · ${project} · ${relTime(a.createdAt)}`}
              </Txt>
            </View>
          </Pressable>
        ))}
      </View>
      {!data.loading && !items.length ? <Empty text={err ?? 'Noch nichts in der Bibliothek.'} /> : null}
      <Txt size={12} color={c.muted}>
        Von anderen geteilte Inhalte kommen später.
      </Txt>
    </Screen>
  )
}
