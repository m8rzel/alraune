// Bibliothek: Artefakte aller Projekte auf allen Macs als große Vorschaukarten (Claude-Stil), filterbar nach Art.
import { useState } from 'react'
import { ScrollView } from 'react-native'
import { router } from 'expo-router'
import type { Artifact } from '@/api/contract'
import { ArtifactCard } from '@/components/ArtifactThumb'
import { Header, Screen } from '@/components/Screen'
import { Chip, Display, Empty, Loading } from '@/components/ui'
import { relTime } from '@/lib/format'
import { useMacsData } from '@/state/data'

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
    <Screen gap={14} header={<Header nav="menu" />}>
      <Display size={28} style={{ paddingTop: 4 }}>
        Bibliothek
      </Display>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0, marginHorizontal: -18 }} contentContainerStyle={{ paddingHorizontal: 18, gap: 8 }}>
        {FILTERS.map((f) => (
          <Chip key={f.id} variant={filter === f.id ? 'on' : 'default'} onPress={() => setFilter(f.id)}>
            {f.label}
          </Chip>
        ))}
      </ScrollView>
      {data.loading && !items.length ? <Loading /> : null}
      {items.map(({ a, project, macId }) => (
        <ArtifactCard
          key={`${macId}:${a.id}`}
          title={a.title}
          kind={a.kind}
          meta={`${project} · ${relTime(a.createdAt)}`}
          previewHeight={170}
          macId={macId}
          artifactId={a.id}
          version={a.version}
          onPress={() => router.push({ pathname: '/artifact/[id]', params: { id: a.id, mac: macId, project: a.projectId } })}
        />
      ))}
      {!data.loading && !items.length ? <Empty text={err ?? 'Noch nichts in der Bibliothek.'} /> : null}
    </Screen>
  )
}
