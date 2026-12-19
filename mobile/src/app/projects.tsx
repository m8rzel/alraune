// Projekte aller Macs (Seitenleiste „Projekte“): je Projekt Gerät und Stand; gesperrte zeigen, wo sie laufen.
import { router } from 'expo-router'
import { Folder, Lock } from 'lucide-react-native'
import type { Project } from '@/api/contract'
import { DrawerButton, Screen, TopBar } from '@/components/Screen'
import { Empty, Group, Loading, Row } from '@/components/ui'
import { relTime } from '@/lib/format'
import { mergeProjects } from '@/state/aggregate'
import { useMacsData } from '@/state/data'
import { useRemote } from '@/state/remote'
import { useTheme } from '@/theme'

export default function Projects() {
  const { c } = useTheme()
  const { conns } = useRemote()
  const projects = useMacsData<Project[]>('projects', (t) => t.call('projects.list'), (e) => e.type === 'projects.changed' || e.type === 'project.updated')
  const refs = mergeProjects(projects.results)
  return (
    <Screen top={<TopBar left={<DrawerButton />} title="Projekte" subtitle={`${refs.length} über ${conns.length} ${conns.length === 1 ? 'Mac' : 'Macs'}`} />}>
      {projects.loading && !refs.length ? <Loading /> : null}
      {refs.length ? (
        <Group>
          {refs.map((p, i) => (
            <Row
              key={`${p.macId}:${p.project.id}`}
              first={i === 0}
              left={p.project.lockedByDevice ? <Lock size={20} color={c.muted} strokeWidth={1.8} /> : <Folder size={20} color={p.project.color || c.muted} strokeWidth={1.8} />}
              title={p.project.name}
              subtitle={p.project.lockedByDevice ? `läuft auf ${p.project.lockedByDevice}` : `${p.deviceName} · ${relTime(p.project.updatedAt)}`}
              chevron
              onPress={() => router.push({ pathname: '/project/[id]', params: { id: p.project.id, mac: p.macId } })}
            />
          ))}
        </Group>
      ) : !projects.loading ? (
        <Empty text={projects.results.find((r) => r.error)?.error ?? 'Noch keine Projekte.'} />
      ) : null}
    </Screen>
  )
}
