// Notice in the sidebar: threads that were interrupted (app quit or crashed, process ended from outside), are now "Stopped"
// and do not continue by themselves.
// "Resume all" or "View individually" (list, click opens the thread). × hides it permanently; resumed
// threads drop out on their own, with none left the notice disappears.
import { useState } from 'react'
import { t, tn } from '@shared/i18n'
import { ChevronDown, ChevronRight, CirclePause, Play, X } from 'lucide-react'
import { act, useApi } from '../lib/api'
import { useStore } from '../lib/store'
import { toast } from '../lib/toast'

export function InterruptedNotice() {
  const s = useStore()
  const notice = useApi('threads.interruptedNotice', [], (e) => e.type === 'thread.updated')
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const list = notice.data?.threads ?? []
  if (!list.length) return null
  const n = list.length

  const resumeAll = async () => {
    setBusy(true)
    const r = await act('threads.resumeInterrupted')
    setBusy(false)
    notice.reload()
    if (!r) return
    if (r.failed.length) toast.error(t('{resumed} resumed, {failed} not: {message}', { resumed: r.resumed, failed: r.failed.length, message: r.failed[0].message }))
    else toast.success(tn(r.resumed, '{count} thread resumed', '{count} threads resumed'))
  }
  const dismiss = async () => {
    await act('threads.dismissInterrupted')
    notice.reload()
  }

  return (
    <div className="flex-none px-3 pt-1 pb-2" data-testid="interrupted-notice">
      <div role="status" className="flex flex-col gap-2 rounded-[10px] border border-line bg-surface px-2.5 py-2 side-[12px] leading-[1.35]">
        <div className="flex items-start gap-2">
          <CirclePause size={14} className="mt-px flex-none text-warn" />
          <span className="min-w-0 flex-1 leading-snug text-ink">
            {tn(n, '{count} thread was interrupted.', '{count} threads were interrupted.')}
          </span>
          <button aria-label={t('Hide notice')} title={t('Hide')} className="-mt-0.5 -mr-1 flex h-5 w-5 flex-none items-center justify-center rounded text-muted hover:bg-hover hover:text-ink" onClick={() => void dismiss()}>
            <X size={12} />
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            disabled={busy}
            onClick={() => void resumeAll()}
            className="inline-flex h-6 flex-none items-center gap-1 rounded-md bg-ink px-2 side-[11.5px] font-medium whitespace-nowrap text-surface hover:opacity-90 disabled:opacity-50"
          >
            <Play size={11} /> {n === 1 ? t('Resume') : t('Resume all')}
          </button>
          <button aria-expanded={open} onClick={() => setOpen(!open)} className="inline-flex h-6 flex-none items-center gap-0.5 rounded-md px-1.5 side-[11.5px] whitespace-nowrap text-text2 hover:bg-hover hover:text-ink">
            {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />} {t('View one by one')}
          </button>
        </div>
        {open && (
          <ul className="m-0 flex max-h-[180px] list-none flex-col gap-px overflow-y-auto p-0">
            {list.map((th) => (
              <li key={th.threadId}>
                <button className="flex w-full min-w-0 flex-col rounded-md px-1.5 py-1 text-left hover:bg-hover" onClick={() => {
                    s.openThread(th.projectId, th.threadId, th.title)
                    // Viewed: leaves the notice (resuming then happens in the thread itself)
                    void act('threads.dismissInterrupted', [th.threadId]).then(() => notice.reload())
                  }}
                >
                  <span className="truncate side-[12.5px] text-ink">{th.title}</span>
                  <span className="truncate side-[11px] text-muted">{th.projectName}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
