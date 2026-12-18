// Composer-Fußzeile im Projekt-Chat: Koordinator (jede installierte und angemeldete Harness) + Modell + Aufwand, Nutzungsring.
// Ein Harness-Wechsel behält den Chat: der Verlauf geht als Übergabe an die neue Harness.
import type { HarnessId, Project } from '@shared/types'
import { HARNESS_LABELS } from '@shared/types'
import { act, useApi } from '../../lib/api'
import { useStore } from '../../lib/store'
import { toast } from '../../lib/toast'
import { HarnessPicker } from './HarnessPicker'
import { UsageRing } from './UsageRing'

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
        note={`Koordinator des Projekts${choice.data?.inherited ? ' · folgt dem Standard aus den Einstellungen' : ''}. Ein Wechsel behält den Chat – der Verlauf geht als Übergabe mit. Threads wählen ihre Harness über das Routing.`}
        allowCustomModel
        onHarness={(next) => {
          if (next === h) return
          set({ harness: next, model: null, effort: null }, `Koordinator: ${HARNESS_LABELS[next]}`)
        }}
        onModel={(m) => set({ ...cur, model: m }, `Koordinator-Modell: ${m ?? 'Standard'}`)}
        onEffort={(e) => set({ ...cur, effort: e }, `Koordinator-Aufwand: ${e ?? 'Standard'}`)}
      />
      <UsageRing harness={h} quota={quotas.data?.find((q) => q.harness === h)} plan={info?.plan} />
    </>
  )
}
