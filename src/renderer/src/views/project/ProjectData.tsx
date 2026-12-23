// Load project-wide data (threads, decisions, artifacts, routing) once and share it.
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import type { Artifact, Decision, Project, RoutingRule, RoutingSuggestion, Thread } from '@shared/types'
import { onUiEvent, useApi } from '../../lib/api'
import { useMarkProjectSeen } from '../../lib/seen'
import { MessageAuthorsProvider } from '../../components/MessageAuthor'

interface ProjectData {
  project: Project
  threads: Thread[]
  threadsMissing: boolean
  decisions: Decision[]
  artifacts: Artifact[]
  /** true once the artifact list has been loaded once (otherwise a missing artifact doesn't count as deleted). */
  artifactsLoaded: boolean
  rules: RoutingRule[]
  suggestions: RoutingSuggestion[]
  busy: boolean
  reloadThreads: () => void
  reloadArtifacts: () => void
  reloadDecisions: () => void
  reloadRouting: () => void
}

const Ctx = createContext<ProjectData | null>(null)

// Remember "currently working" per project, even when the view changes.
const busyMap = new Map<string, boolean>()
onUiEvent((e) => {
  if (e.type === 'coordinator.busy') busyMap.set(e.projectId, e.busy)
})

export function ProjectDataProvider({ project, children }: { project: Project; children: ReactNode }) {
  const pid = project.id
  const threads = useApi('threads.list', [pid], (e) => (e.type === 'thread.updated' || e.type === 'checklist.updated' || (e.type === 'message.created' && e.message.kind === 'thread_card')) && e.projectId === pid)
  useMarkProjectSeen(pid, threads.data ?? [])
  const decisions = useApi('decisions.list', [pid], (e) => e.type === 'decision.updated' && e.projectId === pid)
  // project.updated comes, among others, after deleting an artifact and after moving a thread
  const artifacts = useApi('artifacts.list', [pid], (e) => (e.type === 'message.created' && e.projectId === pid && e.message.kind === 'artifact') || (e.type === 'project.updated' && e.projectId === pid))
  const rules = useApi('routing.rules', [pid], (e) => e.type === 'routing.updated')
  const suggestions = useApi('routing.suggestions', [pid], (e) => e.type === 'routing.updated')
  const [busy, setBusy] = useState(busyMap.get(pid) ?? false)

  useEffect(() => {
    setBusy(busyMap.get(pid) ?? false)
    return onUiEvent((e) => {
      if (e.type === 'coordinator.busy' && e.projectId === pid) setBusy(e.busy)
    })
  }, [pid])

  return (
    <Ctx.Provider
      value={{
        project,
        threads: threads.data ?? [],
        threadsMissing: threads.missing,
        decisions: decisions.data ?? [],
        artifacts: artifacts.data ?? [],
        artifactsLoaded: artifacts.data !== undefined,
        rules: rules.data ?? [],
        suggestions: suggestions.data ?? [],
        busy,
        reloadThreads: threads.reload,
        reloadArtifacts: artifacts.reload,
        reloadDecisions: decisions.reload,
        reloadRouting: () => {
          rules.reload()
          suggestions.reload()
        }
      }}
    >
      <MessageAuthorsProvider projectId={pid}>{children}</MessageAuthorsProvider>
    </Ctx.Provider>
  )
}

export function useProjectData(): ProjectData {
  const v = useContext(Ctx)
  if (!v) throw new Error('ProjectDataProvider is missing')
  return v
}
