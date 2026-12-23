import { useState } from 'react'
import { t } from '@shared/i18n'
import { Check, ChevronRight, Minus, X } from 'lucide-react'
import { SENSITIVE_ITEMS } from '@shared/api/phase2'
import { permissionCardView, permissionOutcome } from '@shared/permission-card'
import type { Decision } from '@shared/types'
import { cx } from '../lib/format'
import { useStore } from '../lib/store'

const btn = 'min-h-8 max-w-full rounded-lg px-3 py-1.5 text-left read-[13px] leading-[1.35] font-medium break-words transition-colors disabled:opacity-50'

function Target({ text }: { text: string }) {
  return <pre className="max-h-48 overflow-auto rounded-lg bg-raised2 px-3 py-2 font-mono read-[12.5px] leading-normal break-words whitespace-pre-wrap text-ink">{text}</pre>
}

/** Permission request: short question, exact target, buttons in a row. Once answered, only one quiet line that can be opened. */
export function PermissionCard({
  decision,
  sending,
  free,
  setFree,
  answer
}: {
  decision: Decision
  sending: string | null
  free: string | null
  setFree: (v: string | null) => void
  answer: (a: string) => Promise<void>
}) {
  const s = useStore()
  const [expanded, setExpanded] = useState(false)
  const view = permissionCardView(decision)
  const outcome = permissionOutcome(decision)

  if (outcome !== 'open') {
    const chosen = decision.options.find((o) => o.id === decision.answer)?.label ?? decision.answer
    const Icon = outcome === 'allowed' ? Check : outcome === 'denied' ? X : Minus
    return (
      <div className="flex flex-col">
        <button
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
          className="-mx-2 flex min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-left read-[13px] leading-[1.35] text-muted transition-colors hover:bg-hover"
        >
          <Icon size={14} strokeWidth={2.2} className={cx('flex-none', outcome === 'allowed' && 'text-ok')} />
          <span className="min-w-0 truncate text-text2">
            {view.title}
            {view.target && <span className="ml-2 font-mono read-[12px]">{view.target}</span>}
          </span>
          <span className="max-w-[55%] flex-none truncate">{outcome === 'cancelled' ? t('Cancelled') : chosen}</span>
          <ChevronRight size={13} className={cx('flex-none transition-transform', expanded && 'rotate-90')} />
        </button>
        {expanded && (
          <div className="flex flex-col gap-2 py-1.5 pl-[22px] read-[13px] leading-normal text-muted">
            <span className="break-words whitespace-pre-wrap text-text2">{decision.question}</span>
            {outcome === 'cancelled' ? (
              <span>{t('Closed without an answer – the run that was waiting for it has ended.')}</span>
            ) : (
              <span className="break-words">{t('Your answer: {answer}', { answer: chosen ?? '–' })}</span>
            )}
          </div>
        )}
      </div>
    )
  }

  // Request from the sensitive list: hint where the entry can be switched off
  const sensitive = SENSITIVE_ITEMS.find((x) => x.id === decision.meta?.sensitive)
  const last = decision.options.length - 1
  return (
    <div className="flex flex-col gap-3 rounded-2xl border border-line2 bg-pop p-4 shadow-[0_1px_3px_rgba(0,0,0,0.05)]">
      <div className="flex flex-col gap-1">
        <span className="read-[14.5px] leading-snug font-semibold break-words text-ink">{view.stored ? t('{title}?', { title: view.title }) : view.title}</span>
        {view.note && <span className="read-[13px] leading-normal break-words whitespace-pre-wrap text-muted">{view.note}</span>}
      </div>
      {view.target && <Target text={view.target} />}
      {decision.recommendation && <span className="read-[13px] leading-normal text-muted">{decision.recommendation}</span>}
      {sensitive && (
        <span className="read-[12.5px] text-muted">
          <span className="text-warn">{t('Sensitive: {item}', { item: t(sensitive.label) })}</span> ·{' '}
          <button className="underline decoration-line3 underline-offset-2 hover:text-ink" onClick={() => s.openSettings('permissions')}>
            {t('can be turned off in Settings')}
          </button>
        </span>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {decision.options.map((o, i) => (
          <button
            key={o.id}
            disabled={!!sending}
            title={o.description}
            onClick={() => void answer(o.id)}
            className={cx(btn, i === 0 ? 'bg-ink text-surface hover:bg-ink2' : i === last ? 'text-text2 hover:bg-hover hover:text-ink' : 'border border-line2 text-ink hover:bg-hover')}
          >
            {sending === o.id ? t('Sending …') : o.label}
          </button>
        ))}
        {free === null && (
          <button disabled={!!sending} className="ml-auto read-[12px] leading-[1.35] text-muted hover:text-ink" onClick={() => setFree('')}>
            {t('Your own answer')}
          </button>
        )}
      </div>
      {free !== null && (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            if (free.trim() && !sending) void answer(free.trim())
          }}
        >
          <input autoFocus className="h-8 min-w-0 flex-1 rounded-lg border border-line2 bg-surface px-2.5 read-[13px] outline-none focus:border-line3" value={free} onChange={(e) => setFree(e.target.value)} placeholder={t('Answer in your own words')} />
          <button disabled={!!sending} className="h-8 rounded-lg bg-ink px-3 read-[12px] leading-[1.35] font-medium text-surface disabled:opacity-50">{t('Answer')}</button>
        </form>
      )}
    </div>
  )
}
