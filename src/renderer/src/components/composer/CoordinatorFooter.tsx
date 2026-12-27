// Composer footer in the project chat: coordinator (any installed and signed-in harness) + model + effort, usage ring.
// Switching the harness keeps the chat: the history is handed over to the new harness.
import type { HarnessId, Project } from '@shared/types'
import { HARNESS_LABELS } from '@shared/types'
import { harnessesFor, quotasFor } from '@shared/harness-pick'
import { act, useApi } from '../../lib/api'
import { useStore } from '../../lib/store'
import { toast } from '../../lib/toast'
import { HarnessPicker } from './HarnessPicker'
import { UsageRing } from './UsageRing'
import { t } from '@shared/i18n'

export function CoordinatorFooter({ project, disabled }: { project: Project | undefined; disabled?: boolean }) {
  const s = useStore()
  // Project on another computer: what is installed and used up over there
  const elsewhere: [string?] = project?.device ? [project.id] : []
  const harness = useApi('harness.list', elsewhere, (e) => e.type === 'harness.updated')
  const quotas = useApi('quota.list', elsewhere, (e) => e.type === 'harness.updated')
  const choice = useApi('coordinator.effective', project ? [project.id] : null, (e) => e.type === 'projects.changed' || (e.type === 'project.updated' && e.projectId === project?.id))
  const h: HarnessId = choice.data?.harness ?? project?.coordinatorHarness ?? 'claude-code'
  // The coordinator uses the project's fixed account, otherwise the default one
  const pins = useApi('accounts.project', project ? [project.id] : null, (e) => (e.type === 'project.updated' && e.projectId === project?.id) || e.type === 'harness.updated')
  const list = harnessesFor(harness.data, pins.data)
  const levels = quotasFor(quotas.data, pins.data)
  const info = list?.find((x) => x.id === h)
  const set = (next: { harness: HarnessId; model: string | null; effort: string | null }, msg: string) => {
    if (!project) return
    void act('coordinator.set', project.id, next).then((r) => {
      if (r) {
        s.reloadProjects()
        choice.reload()
        toast.success(msg)
      }
    })
  }
  const cur = { harness: h, model: choice.data?.model ?? null, effort: choice.data?.effort ?? null }
  return (
    <>
      <HarnessPicker
        harness={h}
        currentHarness={h}
        harnessMode="direct"
        projectId={project?.id}
        model={cur.model}
        effort={cur.effort}
        list={list}
        quotas={levels}
        accountId={pins.data?.[h]}
        accountNote={t('Default account, unless one is fixed in the project settings.')}
        disabled={disabled || !project}
        note={
          choice.data?.inherited
            ? t('Project coordinator · follows the default from Settings. Switching keeps the chat – the history is handed over. Threads pick their harness via routing.')
            : t('Project coordinator. Switching keeps the chat – the history is handed over. Threads pick their harness via routing.')
        }
        allowCustomModel
        onHarness={(next) => {
          if (next === h) return
          set({ harness: next, model: null, effort: null }, t('Coordinator: {harness}', { harness: HARNESS_LABELS[next] }))
        }}
        onModel={(m) => set({ ...cur, model: m }, t('Coordinator model: {model}', { model: m ?? t('Default') }))}
        onEffort={(e) => set({ ...cur, effort: e }, t('Coordinator effort: {effort}', { effort: e ?? t('Default') }))}
      />
      <UsageRing harness={h} quota={levels?.find((q) => q.harness === h)} plan={info?.plan} />
    </>
  )
}
