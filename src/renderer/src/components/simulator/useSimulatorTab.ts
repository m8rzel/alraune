import { useEffect } from 'react'
import { t } from '@shared/i18n'
import { invoke, onUiEvent } from '../../lib/api'
import type { ContentTabInput } from '../../lib/contentTabs'
import { useProjectData } from '../../views/project/ProjectData'

/** Openings by the agent that already led to a tab: closing the tab must not bring it back at the next step. */
const shown = new Set<string>()

/**
 * Tab of this thread's simulator: opens by itself when the agent opens a device while the thread is on screen.
 * Returns the function for the button, or null where there is no simulator (other system, project on another machine).
 */
export function useSimulatorTab(threadId: string, openContent: (input: ContentTabInput) => boolean): (() => void) | null {
  const { project } = useProjectData()
  const possible = window.leitstand?.platform === 'darwin' && (!project.location || project.location === 'local')
  const open = () => void openContent({ kind: 'simulator', threadId, title: t('Simulator') })
  useEffect(() => {
    if (!possible) return
    const check = () =>
      void invoke('sim.session', threadId)
        .then((s) => {
          if (!s?.byAgent || shown.has(s.openedAt)) return
          shown.add(s.openedAt)
          open()
        })
        .catch(() => undefined)
    check()
    return onUiEvent((e) => e.type === 'sim.updated' && !!e.devices && e.threadId === threadId && check())
  }, [threadId, possible]) // eslint-disable-line react-hooks/exhaustive-deps
  return possible ? open : null
}
