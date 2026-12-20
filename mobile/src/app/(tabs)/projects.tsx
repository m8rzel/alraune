// Projekte aller Macs als schlichte Liste: Name, darunter Mac und Stand; gesperrte zeigen, wo sie laufen.
import { Pressable, View } from 'react-native'
import { router } from 'expo-router'
import { Folder, Lock } from 'lucide-react-native'
import type { Project } from '@/api/contract'
import { Header, Screen } from '@/components/Screen'
import { Display, Empty, Loading, Txt } from '@/components/ui'
import { plural, relTime } from '@/lib/format'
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
    <Screen gap={4} header={<Header nav="menu" />}>
      <View style={{ paddingTop: 4, paddingBottom: 10, gap: 2 }}>
        <Display size={28}>Projekte</Display>
        <Txt size={13} color={c.muted}>{`${plural(refs.length, 'Projekt', 'Projekte')} auf ${plural(conns.length, 'Mac', 'Macs')}`}</Txt>
      </View>
      {projects.loading && !refs.length ? <Loading /> : null}
      {refs.map((p) => {
        const locked = !!p.project.lockedByDevice
        return (
          <Pressable
            key={`${p.macId}:${p.project.id}`}
            onPress={() => router.push({ pathname: '/project/[id]', params: { id: p.project.id, mac: p.macId } })}
            accessibilityRole="button"
            accessibilityLabel={`${p.project.name}${locked ? `, läuft auf ${p.project.lockedByDevice}` : `, ${p.deviceName}`}`}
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
                {locked ? `läuft auf ${p.project.lockedByDevice}` : `${p.deviceName} · ${relTime(p.project.updatedAt)}`}
              </Txt>
            </View>
          </Pressable>
        )
      })}
      {!refs.length && !projects.loading ? <Empty text={projects.results.find((r) => r.error)?.error ?? 'Noch keine Projekte.'} /> : null}
    </Screen>
  )
}
