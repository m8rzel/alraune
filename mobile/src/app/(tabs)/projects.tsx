// Projects of all Macs in the sorting chosen on the desktop (projects page): icon, name, below it Mac and status; locked
// ones show where they run.
import { Pressable, View } from 'react-native'
import { router } from 'expo-router'
import { FolderPlus } from 'lucide-react-native'
import type { RemoteStatus } from '@/api/contract'
import { ProjectIcon } from '@/components/ProjectIcon'
import { Header, Screen } from '@/components/Screen'
import { Display, Empty, Loading, Txt } from '@/components/ui'
import { getLocale, t, tn } from '@/i18n'
import { relTime } from '@/lib/format'
import { chosenSort, uniqueProjects } from '@/lib/sidebar'
import { sortProjects } from '@/lib/sidebarOrder'
import { useStableOrder } from '@/lib/stableOrder'
import { useMacsData } from '@/state/data'
import { useRemote } from '@/state/remote'
import { useSidebar } from '@/state/sidebar'
import { useTheme } from '@/theme'

export default function Projects() {
  const { c } = useTheme()
  const { conns } = useRemote()
  const { macs, loading, error } = useSidebar()
  const status = useMacsData<RemoteStatus>('projects-status', (tp) => tp.call('remote.status'), (e) => e.type === 'thread.updated' || e.type === 'projects.changed')
  const working = new Set(status.results.flatMap((r) => (r.data?.activeThreads ?? []).filter((th) => th.status === 'running' || th.status === 'queued').map((th) => th.projectId)))
  const sort = chosenSort(macs)
  const byId = new Map(uniqueProjects(macs).map((p) => [p.project.id, p]))
  const sorted = sortProjects([...byId.values()].map((p) => p.project), sort, getLocale()).flatMap((p) => byId.get(p.id) ?? [])
  // Only by last activity can working projects swap places with every message
  const refs = useStableOrder(sorted, (p) => p.project.id, (p) => sort === 'updated' && working.has(p.project.id))
  return (
    <Screen gap={4} header={<Header nav="menu" />}>
      <View style={{ paddingTop: 4, paddingBottom: 10, gap: 2 }}>
        <Display size={28}>{t('Projects')}</Display>
        <Txt size={13} color={c.muted}>{t('{projects} on {macs}', { projects: tn(refs.length, '{count} project', '{count} projects'), macs: tn(conns.length, '{count} Mac', '{count} Macs') })}</Txt>
      </View>
      <Pressable
        onPress={() => router.push('/new-project')}
        accessibilityRole="button"
        accessibilityLabel={t('New project')}
        style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 60, paddingVertical: 8, opacity: pressed ? 0.55 : 1 })}
      >
        <View style={{ width: 40, height: 40, borderRadius: 12, backgroundColor: c.accentSoft, alignItems: 'center', justifyContent: 'center' }}>
          <FolderPlus size={18} color={c.link} strokeWidth={1.8} />
        </View>
        <Txt size={15.5} weight="medium" color={c.link}>{t('New project')}</Txt>
      </Pressable>
      {loading && !refs.length ? <Loading /> : null}
      {refs.map((p) => {
        const locked = !!p.project.lockedByDevice
        return (
          <Pressable
            key={`${p.macId}:${p.project.id}`}
            onPress={() => router.push({ pathname: '/project/[id]', params: { id: p.project.id, mac: p.macId } })}
            accessibilityRole="button"
            accessibilityLabel={`${p.project.name}, ${locked ? t('running on {device}', { device: p.project.lockedByDevice }) : p.deviceName}`}
            style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 60, paddingVertical: 8, opacity: pressed ? 0.55 : 1 })}
          >
            <ProjectIcon macId={p.macId} id={p.project.id} name={p.project.name} color={p.project.color} size={40} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Txt size={15.5} weight="medium" lines={1}>
                {p.project.name}
              </Txt>
              <Txt size={13} color={c.muted} lines={1}>
                {locked ? t('running on {device}', { device: p.project.lockedByDevice }) : `${p.deviceName} · ${relTime(p.project.updatedAt)}`}
              </Txt>
            </View>
          </Pressable>
        )
      })}
      {!refs.length && !loading ? <Empty text={error ?? t('No projects yet.')} /> : null}
    </Screen>
  )
}
