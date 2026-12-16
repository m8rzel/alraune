// Status je Projekt für die Seitenleiste: laufende Threads, „braucht dich“, ungelesen, Koordinator arbeitet.
import { useEffect, useRef, useState } from 'react'
import type { Project, Thread } from '@shared/types'
import { invoke, onUiEvent } from './api'

export interface ProjectActivity {
  running: number
  needsYou: number
  unread: boolean
  coordinatorBusy: boolean
}

const EMPTY: ProjectActivity = { running: 0, needsYou: 0, unread: false, coordinatorBusy: false }

function summarize(threads: Thread[], busy: boolean): ProjectActivity {
  return {
    running: threads.filter((t) => t.status === 'running' || t.status === 'queued').length,
    needsYou: threads.filter((t) => t.status === 'needs_you').length,
    unread: threads.some((t) => t.unread),
    coordinatorBusy: busy
  }
}

export function useProjectActivity(projects: Project[]): Record<string, ProjectActivity> {
  const [map, setMap] = useState<Record<string, ProjectActivity>>({})
  const busy = useRef<Record<string, boolean>>({})
  const ids = projects.map((p) => p.id).join(',')

  useEffect(() => {
    let alive = true
    const timers = new Map<string, ReturnType<typeof setTimeout>>()
    const load = (pid: string) =>
      invoke('threads.list', pid)
        .then((list) => alive && setMap((m) => ({ ...m, [pid]: summarize(list, !!busy.current[pid]) })))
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
