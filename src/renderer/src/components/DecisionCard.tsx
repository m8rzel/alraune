import { useState } from 'react'
import { t } from '@shared/i18n'
import { Check } from 'lucide-react'
import type { Decision } from '@shared/types'
import { run } from '../lib/api'
import { cx } from '../lib/format'
import { DecisionText } from './DecisionText'
import { PermissionCard } from './PermissionCard'

/** Started free texts per decision: survive unmounting the card in virtualized lists. */
const drafts = new Map<string, string | null>()

/** Decision card with options as buttons; the recommendation is marked. */
export function DecisionCard({ decision, compact, onAnswered }: { decision: Decision; compact?: boolean; onAnswered?: () => void }) {
  const [sending, setSending] = useState<string | null>(null)
  const [free, setFreeState] = useState<string | null>(() => drafts.get(decision.id) ?? null)
  const setFree = (v: string | null) => {
    if (v === null) drafts.delete(decision.id)
    else drafts.set(decision.id, v)
    setFreeState(v)
  }
  const open = decision.status === 'open'
  const answer = async (a: string) => {
    setSending(a)
    await run('decisions.answer', decision.id, a)
    drafts.delete(decision.id)
    setSending(null)
    onAnswered?.()
  }

  if (compact) {
    const buttons = (
      <div className="flex flex-wrap gap-1.5">
        {decision.options.map((o) => (
          <button
            key={o.id}
            disabled={!open || !!sending}
            onClick={(e) => {
              e.stopPropagation()
              void answer(o.id)
            }}
            title={o.description}
            className={cx(
              'h-[30px] rounded-lg border bg-surface px-2.5 read-[12px] leading-[1.35] font-medium transition-colors hover:bg-hover disabled:opacity-50',
              o.recommended ? 'border-ink text-ink' : 'border-line2 text-text2'
            )}
          >
            {o.label}
            {o.recommended ? t(' · recommended') : ''}
          </button>
        ))}
      </div>
    )
    if (decision.kind === 'permission') return buttons
    return (
      <div className="flex flex-col gap-2">
        <DecisionText decision={decision} compact />
        {buttons}
      </div>
    )
  }

  if (decision.kind === 'permission') return <PermissionCard decision={decision} sending={sending} free={free} setFree={setFree} answer={answer} />

  const letter = (i: number) => String.fromCharCode(65 + i)
  const chosenIdx = decision.options.findIndex((o) => o.id === decision.answer)
  return (
    <div className="flex flex-col gap-2.5 rounded-[14px] border border-line2 bg-surface p-3.5">
      <div className="flex items-start gap-2">
        <DecisionText decision={decision} />
        {!open && <span className="flex-none read-[12px] leading-[1.35] text-muted">{decision.status === 'cancelled' ? t('Cancelled') : t('Answered')}</span>}
      </div>
      {decision.options.map((o, i) => {
        const isChosen = !open && i === chosenIdx
        return (
          <button
            key={o.id}
            disabled={!open || !!sending}
            aria-pressed={isChosen || undefined}
            onClick={() => answer(o.id)}
            className={cx(
              'flex items-start gap-2.5 rounded-[10px] border px-3 py-2.5 text-left read-[14px] transition-colors',
              open ? 'bg-surface hover:bg-hover disabled:opacity-60' : 'cursor-default',
              isChosen ? 'border-ink bg-hover' : o.recommended && open ? 'border-ink' : 'border-line2',
              !open && !isChosen && 'opacity-55'
            )}
          >
            <span className={cx('flex h-[22px] w-[22px] flex-none items-center justify-center rounded-md border read-[11.5px] font-semibold', isChosen ? 'border-ink bg-ink text-surface' : 'border-line3 text-text2')}>
              {isChosen ? <Check size={13} strokeWidth={3} /> : letter(i)}
            </span>
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="flex w-full items-center">
                <span className={cx(isChosen && 'font-medium')}>{o.label}</span>
                {o.recommended && open && <span className="ml-auto read-[11px] text-muted">{t('Recommended')}</span>}
                {sending === o.id && <span className="ml-auto read-[11px] text-muted">{t('Sending …')}</span>}
                {isChosen && <span className="ml-auto read-[11px] text-muted">{t('Chosen')}</span>}
              </span>
              {o.description && <span className="read-[13px] text-muted">{o.description}</span>}
            </span>
          </button>
        )
      })}
      {open ? (
        free === null ? (
          <button className="self-start read-[12px] leading-[1.35] text-muted underline decoration-line3 underline-offset-2 hover:text-ink" onClick={() => setFree('')}>
            {t('Your own answer')}
          </button>
        ) : (
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              if (free.trim()) void answer(free.trim())
            }}
          >
            <input autoFocus className="h-8 flex-1 rounded-lg border border-line2 bg-surface px-2.5 read-[13px] outline-none focus:border-line3" value={free} onChange={(e) => setFree(e.target.value)} placeholder={t('Answer in your own words')} />
            <button className="h-8 rounded-lg bg-ink px-3 read-[12px] leading-[1.35] font-medium text-surface">{t('Answer')}</button>
          </form>
        )
      ) : decision.status === 'cancelled' ? (
        <span className="read-[13px] text-muted">{t('Closed without an answer – the run that was waiting for it has ended.')}</span>
      ) : chosenIdx === -1 ? (
        <span className="read-[13px] text-text2">
          {t('Your own answer:')} <b className="font-medium">{decision.answer ?? '–'}</b>
        </span>
      ) : null}
    </div>
  )
}
