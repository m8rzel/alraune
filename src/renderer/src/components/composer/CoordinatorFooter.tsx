// Composer-Fußzeile im Projekt-Chat und auf der Startseite: Koordinator (Claude Code) + Modell, Nutzungsring.
import type { Project } from '@shared/types'
import { act, useApi } from '../../lib/api'
import { useStore } from '../../lib/store'
import { toast } from '../../lib/toast'
import { HarnessPicker } from './HarnessPicker'
import { UsageRing } from './UsageRing'

export function CoordinatorFooter({ project, disabled }: { project: Project | undefined; disabled?: boolean }) {
  const s = useStore()
  const harness = useApi('harness.list', [], (e) => e.type === 'harness.updated')
  const quotas = useApi('quota.list', [], (e) => e.type === 'harness.updated')
  const info = harness.data?.find((h) => h.id === 'claude-code')
  return (
    <>
      <HarnessPicker
        harness="claude-code"
        currentHarness="claude-code"
        model={project?.coordinatorModel ?? null}
        effort={null}
        list={harness.data}
        quotas={quotas.data}
        disabled={disabled || !project}
        harnessLocked="Der Koordinator läuft immer mit Claude Code (Agent SDK). Threads wählen ihre Harness per Routing."
        note="Koordinator des Projekts. Threads wählen ihre Harness automatisch über das Routing."
        allowCustomModel
        effortReason="Der Koordinator hat keine Aufwand-Einstellung."
        onModel={(m) => {
          if (!project) return
          void act('projects.update', project.id, { coordinatorModel: m }).then((r) => {
            if (r) {
              s.reloadProjects()
              toast.success(`Koordinator-Modell: ${m ?? 'Standard'}`)
            }
          })
        }}
      />
      <UsageRing harness="claude-code" quota={quotas.data?.find((q) => q.harness === 'claude-code')} plan={info?.plan} />
    </>
  )
}
