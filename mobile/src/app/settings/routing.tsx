// The Mac's routing rules (read only): which task kind goes to which harness, model and effort.
import type { Project, RoutingRule } from '@/api/contract'
import { ProjectIcon } from '@/components/ProjectIcon'
import { DataState, DetailRow, MacSwitch, SettingsPage, useSelectedMacData } from '@/components/SettingsPage'
import { Group, HarnessBadge, Tag, Txt } from '@/components/ui'
import { t } from '@/i18n'
import { effortLabel, harnessMeta } from '@/lib/format'
import { useTheme } from '@/theme'

// Like TASK_KIND_LABELS on the desktop (src/shared/types.ts); English source text for t()
const TASK_KIND_LABELS: Record<string, string> = {
  code: 'Code and PRs',
  research: 'Research',
  review: 'Review',
  writing: 'Writing',
  data: 'Data on the device',
  design: 'Design',
  ops: 'Ops and deploy',
  other: 'Other',
}
const kindLabel = (k: string) => (TASK_KIND_LABELS[k] ? t(TASK_KIND_LABELS[k]) : k)

export default function RoutingScreen() {
  const { c } = useTheme()
  const d = useSelectedMacData<{ rules: RoutingRule[]; projects: Project[] }>(
    'routing',
    async (tp) => {
      const [rules, projects] = await Promise.all([tp.call('routing.rules'), tp.call('projects.list').catch(() => [] as Project[])])
      return { rules, projects }
    },
    (e) => e.type === 'projects.changed'
  )
  const rules = d.data?.rules ?? []
  const projectOf = (id: string | null) => {
    const p = d.data?.projects.find((x) => x.id === id)
    return p ? <ProjectIcon macId={d.macId ?? undefined} id={p.id} name={p.name} color={p.color} size={20} /> : null
  }
  const projectName = (id: string | null) => (id ? (d.data?.projects.find((p) => p.id === id)?.name ?? t('Project')) : t('All projects'))

  return (
    <SettingsPage title="Routing" subtitle={d.conn?.mac.name}>
      <MacSwitch conns={d.conns} value={d.macId} onChange={d.setMacId} />
      <DataState loading={d.loading} error={d.error} hasData={!!d.data} empty={!rules.length} emptyText={t('No routing rules. The coordinator then picks the harness itself.')} onRetry={() => void d.reload()} offline={d.conn?.state === 'offline'} />
      {rules.length ? (
        <Group>
          {rules.map((r, i) => (
            <DetailRow
              key={r.id}
              first={i === 0}
              left={<HarnessBadge harness={r.harness} />}
              title={r.label ?? kindLabel(r.taskKind)}
              meta={[r.label ? kindLabel(r.taskKind) : null, projectName(r.projectId)].filter(Boolean).join(' · ')}
              description={[harnessMeta(r.harness).label, r.model ?? t('Default model'), r.effort ? t('Effort {effort}', { effort: effortLabel(r.effort) }) : null].filter(Boolean).join(' · ')}
              tags={
                <>
                  {projectOf(r.projectId)}
                  {r.enabled ? <Tag variant="ok">{t('active')}</Tag> : <Tag>{t('off')}</Tag>}
                  <Tag>{t('applied {count}×', { count: r.appliedCount })}</Tag>
                </>
              }
            />
          ))}
        </Group>
      ) : null}
      <Txt size={12.5} color={c.muted}>
        {t('You create and change rules on the Mac.')}
      </Txt>
    </SettingsPage>
  )
}
