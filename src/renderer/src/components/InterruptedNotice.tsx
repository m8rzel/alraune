// Einmaliger Hinweis in der Seitenleiste nach einem Neustart: Threads, die beim Beenden liefen und jetzt „Gestoppt“ sind.
// „Alle fortsetzen“ oder „Einzeln ansehen“ (Liste, Klick öffnet den Thread). × blendet ihn dauerhaft aus; fortgesetzte
// Threads fallen von selbst heraus, ohne verbleibende verschwindet der Hinweis.
import { useState } from 'react'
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
    if (r.failed.length) toast.error(`${r.resumed} fortgesetzt, ${r.failed.length} nicht: ${r.failed[0].message}`)
    else toast.success(`${r.resumed} ${r.resumed === 1 ? 'Thread' : 'Threads'} fortgesetzt`)
  }
  const dismiss = async () => {
    await act('threads.dismissInterrupted')
    notice.reload()
  }

  return (
    <div className="flex-none px-3 pt-1 pb-2" data-testid="interrupted-notice">
      <div role="status" className="flex flex-col gap-2 rounded-[10px] border border-line bg-surface px-2.5 py-2 text-xs">
        <div className="flex items-start gap-2">
          <CirclePause size={14} className="mt-px flex-none text-warn" />
          <span className="min-w-0 flex-1 leading-snug text-ink">
            {n === 1 ? '1 Thread wurde' : `${n} Threads wurden`} beim Beenden angehalten.
          </span>
          <button aria-label="Hinweis ausblenden" title="Ausblenden" className="-mt-0.5 -mr-1 flex h-5 w-5 flex-none items-center justify-center rounded text-muted hover:bg-hover hover:text-ink" onClick={() => void dismiss()}>
            <X size={12} />
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            disabled={busy}
            onClick={() => void resumeAll()}
            className="inline-flex h-6 flex-none items-center gap-1 rounded-md bg-ink px-2 text-[11.5px] font-medium whitespace-nowrap text-surface hover:opacity-90 disabled:opacity-50"
          >
            <Play size={11} /> {n === 1 ? 'Fortsetzen' : 'Alle fortsetzen'}
          </button>
          <button aria-expanded={open} onClick={() => setOpen(!open)} className="inline-flex h-6 flex-none items-center gap-0.5 rounded-md px-1.5 text-[11.5px] whitespace-nowrap text-text2 hover:bg-hover hover:text-ink">
            {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />} Einzeln ansehen
          </button>
        </div>
        {open && (
          <ul className="m-0 flex max-h-[180px] list-none flex-col gap-px overflow-y-auto p-0">
            {list.map((t) => (
              <li key={t.threadId}>
                <button className="flex w-full min-w-0 flex-col rounded-md px-1.5 py-1 text-left hover:bg-hover" onClick={() => {
                    s.openThread(t.projectId, t.threadId, t.title)
                    // Angesehen: verlässt den Hinweis (Fortsetzen geht dann im Thread selbst)
                    void act('threads.dismissInterrupted', [t.threadId]).then(() => notice.reload())
                  }}
                >
                  <span className="truncate text-[12.5px] text-ink">{t.title}</span>
                  <span className="truncate text-[11px] text-muted">{t.projectName}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
