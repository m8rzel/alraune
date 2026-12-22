// Progress when syncing many entries: small circle on the project row in the sidebar and a line in the
// sync status. The main process only reports runs above the threshold and at most four times per second (src/main/sync/progress.ts)
// with the event 'sync.progress' including the payload – no polling per report.
import { useSyncExternalStore } from 'react'
import type { SyncProgress } from '@shared/api/sync'
import { progressText, summarize } from '@shared/sync-progress'
import { invoke, onUiEvent } from '../../lib/api'
import { ProgressRing } from '../ui'

const EMPTY: SyncProgress[] = []
let items: SyncProgress[] = EMPTY
let stop: (() => void) | null = null
const subs = new Set<() => void>()

function set(next: SyncProgress[]): void {
  items = next.length ? next : EMPTY
  subs.forEach((fn) => fn())
}

function subscribe(fn: () => void): () => void {
  subs.add(fn)
  if (!stop) {
    stop = onUiEvent((e) => {
      if (e.type === 'sync.progress') set(e.items)
    })
    // Is something already running (window reloaded)? Ask once
    invoke('sync.progress')
      .then((list) => set(list))
      .catch(() => {})
  }
  return () => {
    subs.delete(fn)
    if (subs.size) return
    stop?.()
    stop = null
    items = EMPTY
  }
}

export function useSyncProgress(): SyncProgress[] {
  return useSyncExternalStore(subscribe, () => items)
}

/** Circle on the project row; nothing as long as no large sync is running for this project */
export function ProjectSyncProgress({ projectId }: { projectId: string }) {
  const s = summarize(useSyncProgress(), projectId)
  if (!s) return null
  const text = progressText(s)
  return (
    <span title={text} role="status" aria-label={text} data-testid="project-sync-progress" className="flex h-[18px] w-[18px] flex-none items-center justify-center">
      <ProgressRing value={s.fraction ?? 0.25} size={14} spin={s.fraction === null} color="var(--c-info)" />
    </span>
  )
}

/** Line in the sync status (Settings → Storage): all running syncs together */
export function SyncProgressLine() {
  const s = summarize(useSyncProgress())
  if (!s) return null
  const text = progressText(s)
  return (
    <div className="flex items-center gap-2 text-[13px] text-text2" role="status" data-testid="sync-progress-line">
      <ProgressRing value={s.fraction ?? 0.25} size={14} spin={s.fraction === null} color="var(--c-info)" />
      <span className="min-w-0 flex-1 truncate tabular-nums">{text}</span>
    </div>
  )
}
