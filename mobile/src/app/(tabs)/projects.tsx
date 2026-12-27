// Projects of all Macs as a plain list: name, below it Mac and status; locked ones show where they run.
import { Pressable, View } from 'react-native'
import { router } from 'expo-router'
import { Folder, FolderPlus, Lock } from 'lucide-react-native'
import type { Project, RemoteStatus } from '@/api/contract'
import { Header, Screen } from '@/components/Screen'
import { Display, Empty, Loading, Txt } from '@/components/ui'
import { t, tn } from '@/i18n'
import { relTime } from '@/lib/format'
import { useStableOrder } from '@/lib/stableOrder'
import { mergeProjects } from '@/state/aggregate'
import { useMacsData } from '@/state/data'
import { useRemote } from '@/state/remote'
import { useTheme } from '@/theme'

export default function Projects() {
  const { c } = useTheme()
  const { conns } = useRemote()
  const projects = useMacsData<Project[]>('projects', (tp) => tp.call('projects.list'), (e) => e.type === 'projects.changed' || e.type === 'project.updated')
  const status = useMacsData<RemoteStatus>('projects-status', (tp) => tp.call('remote.status'), (e) => e.type === 'thread.updated' || e.type === 'projects.changed')
  const working = new Set(status.results.flatMap((r) => (r.data?.activeThreads ?? []).filter((th) => th.status === 'running' || th.status === 'queued').map((th) => th.projectId)))
  const refs = useStableOrder(
    mergeProjects(projects.results),
    (p) => p.project.id,
    (p) => working.has(p.project.id)
  )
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
      {projects.loading && !refs.length ? <Loading /> : null}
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
            <View style={{ width: 40, height: 40, borderRadius: 12, backgroundColor: c.raised2, alignItems: 'center', justifyContent: 'center' }}>
              {locked ? <Lock size={18} color={c.muted} strokeWidth={1.8} /> : <Folder size={18} color={p.project.color || c.text2} strokeWidth={1.8} />}
            </View>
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
      {!refs.length && !projects.loading ? <Empty text={projects.results.find((r) => r.error)?.error ?? t('No projects yet.')} /> : null}
    </Screen>
  )
}
