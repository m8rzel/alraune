// Status per project for the sidebar: running threads, "needs you", unread, coordinator working.
import { useEffect, useState } from 'react'
import type { Project } from '@shared/types'
import { invoke, onUiEvent } from './api'
import { summarizeThreads, type ProjectActivity } from './statusDots'

const EMPTY: ProjectActivity = { running: 0, needsYou: 0, unreadAt: null, coordinatorBusy: false }

/** Which coordinators are working, known only from events: shared, so that a page opened later knows it too */
const busy: Record<string, boolean> = {}

export function useProjectActivity(projects: Project[]): Record<string, ProjectActivity> {
  const [map, setMap] = useState<Record<string, ProjectActivity>>({})
  // Nobody answers for an unreachable computer; once it is back, its project is new in the list and gets loaded
  const offline = new Set(projects.filter((p) => p.device?.offline).map((p) => p.id))
  const ids = projects
    .map((p) => p.id)
    .filter((id) => !offline.has(id))
    .sort()
    .join(',') // sorted: a new order alone loads nothing again

  useEffect(() => {
    let alive = true
    const timers = new Map<string, ReturnType<typeof setTimeout>>()
    const load = (pid: string) =>
      invoke('threads.list', pid)
        .then((list) => alive && setMap((m) => ({ ...m, [pid]: summarizeThreads(list, !!busy[pid]) })))
        .catch(() => {})
    const list = ids ? ids.split(',') : []
    list.forEach((pid) => void load(pid))
    const off = onUiEvent((e) => {
      if (e.type === 'coordinator.busy') {
        busy[e.projectId] = e.busy
        setMap((m) => ({ ...m, [e.projectId]: { ...(m[e.projectId] ?? EMPTY), coordinatorBusy: e.busy } }))
      }
      if ((e.type === 'thread.updated' || (e.type === 'message.created' && e.message.kind === 'thread_card')) && list.includes(e.projectId)) {
        const pid = e.projectId
        clearTimeout(timers.get(pid))
        timers.set(pid, setTimeout(() => void load(pid), 250))
      }
    })
    return () => {
      alive = false
      off()
      timers.forEach((t) => clearTimeout(t))
    }
  }, [ids])

  return offline.size ? Object.fromEntries(Object.entries(map).filter(([id]) => !offline.has(id))) : map
}

export function activityOf(map: Record<string, ProjectActivity>, id: string): ProjectActivity {
  return map[id] ?? EMPTY
}
