// Routing-Regeln des Macs (nur lesen): welche Aufgabenart an welches Harness, Modell und Aufwand geht.
import type { Project, RoutingRule } from '@/api/contract'
import { DataState, DetailRow, MacSwitch, SettingsPage, useSelectedMacData } from '@/components/SettingsPage'
import { Group, HarnessBadge, Tag, Txt } from '@/components/ui'
import { effortLabel, harnessMeta } from '@/lib/format'
import { useTheme } from '@/theme'

// Wie TASK_KIND_LABELS im Desktop (src/shared/types.ts)
const TASK_KIND_LABELS: Record<string, string> = {
  code: 'Code und PRs',
  research: 'Recherche',
  review: 'Review',
  writing: 'Texte',
  data: 'Daten auf dem Gerät',
  design: 'Design',
  ops: 'Betrieb und Deploy',
  other: 'Sonstiges',
}
const kindLabel = (k: string) => TASK_KIND_LABELS[k] ?? k

export default function RoutingScreen() {
  const { c } = useTheme()
  const d = useSelectedMacData<{ rules: RoutingRule[]; projects: Project[] }>(
    'routing',
    async (t) => {
      const [rules, projects] = await Promise.all([t.call('routing.rules'), t.call('projects.list').catch(() => [] as Project[])])
      return { rules, projects }
    },
    (e) => e.type === 'projects.changed'
  )
  const rules = d.data?.rules ?? []
  const projectName = (id: string | null) => (id ? (d.data?.projects.find((p) => p.id === id)?.name ?? 'Projekt') : 'Alle Projekte')

  return (
    <SettingsPage title="Routing" subtitle={d.conn?.mac.name}>
      <MacSwitch conns={d.conns} value={d.macId} onChange={d.setMacId} />
      <DataState loading={d.loading} error={d.error} hasData={!!d.data} empty={!rules.length} emptyText="Keine Routing-Regeln. Der Koordinator wählt das Harness dann selbst." onRetry={() => void d.reload()} offline={d.conn?.state === 'offline'} />
      {rules.length ? (
        <Group>
          {rules.map((r, i) => (
            <DetailRow
              key={r.id}
              first={i === 0}
              left={<HarnessBadge harness={r.harness} />}
              title={r.label ?? kindLabel(r.taskKind)}
              meta={[r.label ? kindLabel(r.taskKind) : null, projectName(r.projectId)].filter(Boolean).join(' · ')}
              description={[harnessMeta(r.harness).label, r.model ?? 'Standardmodell', r.effort ? `Aufwand ${effortLabel(r.effort)}` : null].filter(Boolean).join(' · ')}
              tags={
                <>
                  {r.enabled ? <Tag variant="ok">aktiv</Tag> : <Tag>aus</Tag>}
                  <Tag>{`${r.appliedCount}× angewendet`}</Tag>
                </>
              }
            />
          ))}
        </Group>
      ) : null}
      <Txt size={12.5} color={c.muted}>
        Regeln legst du am Mac an und änderst sie dort.
      </Txt>
    </SettingsPage>
  )
}
