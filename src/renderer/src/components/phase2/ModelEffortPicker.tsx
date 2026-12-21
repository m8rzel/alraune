// Modell und Aufwand im Thread umschalten. Gilt für die nächste Nachricht und wird am Thread gespeichert.
// Bei vorgemerktem Harness-Wechsel wird für die Ziel-Harness vorgemerkt.
import { useEffect, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { EFFORT_LABELS, HARNESS_EFFORTS } from '@shared/api/phase2'
import type { HarnessId, HarnessInfo, Thread } from '@shared/types'
import { HARNESS_LABELS } from '@shared/types'
import { act } from '../../lib/api'
import { cx } from '../../lib/format'
import { t } from '@shared/i18n'

export function ModelEffortPicker({
  thread,
  harness,
  info,
  pending,
  onPending,
  onSaved
}: {
  thread: Thread
  /** Harness der nächsten Nachricht (bei vorgemerktem Wechsel die neue). */
  harness: HarnessId
  info: HarnessInfo | undefined
  /** Vorgemerkte Wahl für einen Wechsel (noch nicht am Thread). */
  pending: { model: string | null; effort: string | null } | null
  onPending: (v: { model: string | null; effort: string | null }) => void
  onSaved: () => void
}) {
  const [open, setOpen] = useState(false)
  const [custom, setCustom] = useState('')
  const ref = useRef<HTMLDivElement>(null)
  const switching = harness !== thread.harness
  const model = switching ? (pending?.model ?? null) : thread.model
  const effort = switching ? (pending?.effort ?? null) : thread.effort
  const efforts = HARNESS_EFFORTS[harness]
  const models = [...new Set([...(info?.models ?? []), ...(model ? [model] : [])])]

  useEffect(() => {
    if (!open) return
    const h = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false)
    setTimeout(() => window.addEventListener('mousedown', h), 0)
    return () => window.removeEventListener('mousedown', h)
  }, [open])

  const apply = async (m: string | null, e: string | null) => {
    const res = await act('threads.setModel', thread.id, m, e, harness)
    if (!res) return
    if (switching) onPending({ model: m, effort: e })
    else onSaved()
  }

  return (
    <div ref={ref} className="relative ml-1.5">
      <button onClick={() => setOpen((v) => !v)} className="flex items-center gap-1 rounded-md px-1.5 py-0.5 hover:bg-hover" title={t('Model and effort for the next message')}>
        <b className="font-medium text-ink">{model ?? `${info?.models[0] ?? t('Default model')}`}</b>
        {!model && <span className="text-faint">{t('(default)')}</span>}
        {effort ? <span>· {EFFORT_LABELS[effort] ? t(EFFORT_LABELS[effort]) : effort}</span> : null}
        <ChevronDown size={12} />
      </button>
      {open && (
        <div className="absolute right-0 bottom-8 z-20 flex w-[280px] flex-col gap-2 rounded-xl border border-line bg-white p-2.5 text-[13px] text-ink shadow-[0_6px_18px_rgba(0,0,0,0.08)] animate-pop-in">
          <span className="text-xs text-muted">
            {switching
              ? t('Model for {harness} · applies from the next message (after the switch)', { harness: HARNESS_LABELS[harness] })
              : t('Model for {harness} · applies from the next message', { harness: HARNESS_LABELS[harness] })}
          </span>
          <div className="flex max-h-[180px] flex-col overflow-y-auto">
            <button className={cx('rounded-lg px-2 py-1.5 text-left hover:bg-hover', !model && 'font-medium')} onClick={() => void apply(null, effort)}>
              {t('CLI default')}
            </button>
            {models.map((m) => (
              <button key={m} className={cx('rounded-lg px-2 py-1.5 text-left font-mono text-xs hover:bg-hover', m === model && 'bg-[#F3F1EC] font-medium')} onClick={() => void apply(m, effort)}>
                {m}
              </button>
            ))}
          </div>
          <form
            className="flex gap-1.5"
            onSubmit={(e) => {
              e.preventDefault()
              if (custom.trim()) void apply(custom.trim(), effort).then(() => setCustom(''))
            }}
          >
            <input value={custom} onChange={(e) => setCustom(e.target.value)} placeholder={t('Enter another model')} className="h-[28px] min-w-0 flex-1 rounded-lg border border-[#E3E1DB] px-2 font-mono text-xs outline-none focus:border-[#C9C7C1]" />
            <button type="submit" className="h-[28px] rounded-lg border border-[#DEDBD4] px-2 text-xs hover:bg-hover">
              {t('Set')}
            </button>
          </form>
          <div className="flex flex-col gap-1 border-t border-[#F0EEEA] pt-2">
            <span className="text-xs text-muted">{t('Effort')}</span>
            {efforts.length ? (
              <span className="flex rounded-lg bg-[#F3F1EC] p-0.5">
                {[null, ...efforts].map((e) => (
                  <button
                    key={e ?? 'default'}
                    onClick={() => void apply(model, e)}
                    className={cx('h-[24px] flex-1 rounded-md text-xs', effort === e ? 'bg-white font-medium text-ink shadow-[0_1px_2px_rgba(0,0,0,0.06)]' : 'text-muted hover:text-ink')}
                  >
                    {e ? (EFFORT_LABELS[e] ? t(EFFORT_LABELS[e]) : e) : t('Default')}
                  </button>
                ))}
              </span>
            ) : (
              <span className="text-xs text-faint">{t('{harness} has no effort option.', { harness: HARNESS_LABELS[harness] })}</span>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
