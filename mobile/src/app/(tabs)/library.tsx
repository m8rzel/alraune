// Library: artifacts of all projects on all Macs as large preview cards (Claude style), filterable by kind.
import { useState } from 'react'
import { ScrollView } from 'react-native'
import { router } from 'expo-router'
import { INBOX_PROJECT_ID, type Artifact } from '@/api/contract'
import { ArtifactCard } from '@/components/ArtifactThumb'
import { ProjectIcon } from '@/components/ProjectIcon'
import { Header, Screen } from '@/components/Screen'
import { Chip, Display, Empty, Loading } from '@/components/ui'
import { relTime } from '@/lib/format'
import { useMacsData } from '@/state/data'
import { t } from '@/i18n'

type Filter = 'all' | 'html' | 'markdown' | 'image' | 'file'
const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'html', label: 'Artifacts' },
  { id: 'markdown', label: 'Documents' },
  { id: 'image', label: 'Images' },
  { id: 'file', label: 'Files' },
]
interface Item {
  a: Artifact
  project: string
  color: string
  macId: string
}

export default function Library() {
  const [filter, setFilter] = useState<Filter>('all')
  const data = useMacsData<Item[]>(
    'library',
    async (tp, conn) => {
      const ps = (await tp.call('projects.list')).filter((p) => !p.archived && !p.lockedByDevice)
      const lists = await Promise.all(ps.map(async (p) => (await tp.call('artifacts.list', p.id)).map((a) => ({ a, project: p.name, color: p.color, macId: conn.mac.id }))))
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
        {t('Library')}
      </Display>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0, marginHorizontal: -18 }} contentContainerStyle={{ paddingHorizontal: 18, gap: 8 }}>
        {FILTERS.map((f) => (
          <Chip key={f.id} variant={filter === f.id ? 'on' : 'default'} onPress={() => setFilter(f.id)}>
            {t(f.label)}
          </Chip>
        ))}
      </ScrollView>
      {data.loading && !items.length ? <Loading /> : null}
      {items.map(({ a, project, color, macId }) => (
        <ArtifactCard
          key={`${macId}:${a.id}`}
          title={a.title}
          kind={a.kind}
          meta={`${project} · ${relTime(a.createdAt)}`}
          icon={a.projectId === INBOX_PROJECT_ID ? null : <ProjectIcon macId={macId} id={a.projectId} name={project} color={color} size={28} />}
          previewHeight={170}
          macId={macId}
          artifactId={a.id}
          version={a.version}
          onPress={() => router.push({ pathname: '/artifact/[id]', params: { id: a.id, mac: macId, project: a.projectId } })}
        />
      ))}
      {!data.loading && !items.length ? <Empty text={err ?? t('Nothing in the library yet.')} /> : null}
    </Screen>
  )
}
