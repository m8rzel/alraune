// Composer-Fußzeile im Projekt-Chat: Koordinator (jede installierte und angemeldete Harness) + Modell + Aufwand, Nutzungsring.
// Ein Harness-Wechsel behält den Chat: der Verlauf geht als Übergabe an die neue Harness.
import type { HarnessId, Project } from '@shared/types'
import { HARNESS_LABELS } from '@shared/types'
import { act, useApi } from '../../lib/api'
import { useStore } from '../../lib/store'
import { toast } from '../../lib/toast'
import { HarnessPicker } from './HarnessPicker'
import { UsageRing } from './UsageRing'
import { t } from '@shared/i18n'

export function CoordinatorFooter({ project, disabled }: { project: Project | undefined; disabled?: boolean }) {
  const s = useStore()
  const harness = useApi('harness.list', [], (e) => e.type === 'harness.updated')
  const quotas = useApi('quota.list', [], (e) => e.type === 'harness.updated')
  const choice = useApi('coordinator.effective', project ? [project.id] : null, (e) => e.type === 'projects.changed' || (e.type === 'project.updated' && e.projectId === project?.id))
  const h: HarnessId = choice.data?.harness ?? project?.coordinatorHarness ?? 'claude-code'
  const info = harness.data?.find((x) => x.id === h)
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
        list={harness.data}
        quotas={quotas.data}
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
      <UsageRing harness={h} quota={quotas.data?.find((q) => q.harness === h)} plan={info?.plan} />
    </>
  )
}
