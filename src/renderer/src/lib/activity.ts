// Status per project for the sidebar: running threads, "needs you", unread, coordinator working.
import { useEffect, useRef, useState } from 'react'
import type { Project } from '@shared/types'
import { invoke, onUiEvent } from './api'
import { summarizeThreads, type ProjectActivity } from './statusDots'

const EMPTY: ProjectActivity = { running: 0, needsYou: 0, unreadAt: null, coordinatorBusy: false }

export function useProjectActivity(projects: Project[]): Record<string, ProjectActivity> {
  const [map, setMap] = useState<Record<string, ProjectActivity>>({})
  const busy = useRef<Record<string, boolean>>({})
  const ids = projects.map((p) => p.id).join(',')

  useEffect(() => {
    let alive = true
    const timers = new Map<string, ReturnType<typeof setTimeout>>()
    const load = (pid: string) =>
      invoke('threads.list', pid)
        .then((list) => alive && setMap((m) => ({ ...m, [pid]: summarizeThreads(list, !!busy.current[pid]) })))
        .catch(() => {})
    const list = ids ? ids.split(',') : []
    list.forEach((pid) => void load(pid))
    const off = onUiEvent((e) => {
      if (e.type === 'coordinator.busy') {
        busy.current[e.projectId] = e.busy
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

  return map
}

export function activityOf(map: Record<string, ProjectActivity>, id: string): ProjectActivity {
  return map[id] ?? EMPTY
}
