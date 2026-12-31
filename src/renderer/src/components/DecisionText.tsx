import { useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { t } from '@shared/i18n'
import { decisionAsk, isWeighty, plainBlock, sameAnswer } from '@shared/decision-card'
import type { Decision } from '@shared/types'
import { cx } from '../lib/format'
import { Markdown } from './Markdown'

/**
 * Text of a question card: the question in bold, the explanation calm below it, background behind "More" (unless it mentions
 * costs or loss). Cards with only one text stay in normal type; bold is only what the agent marked.
 */
export function DecisionText({ decision, compact }: { decision: Decision; compact?: boolean }) {
  const [more, setMore] = useState(false)
  const ask = decisionAsk(decision)
  const { recommendation } = decision
  // Older cards also stored the recommended answer here; it is already marked below
  const advice = decision.status === 'open' && recommendation && !decision.options.some((o) => o.id === recommendation || sameAnswer(o.label, recommendation)) ? recommendation : null
  const weighty = !!ask?.background && isWeighty(ask.background)
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
      {ask ? (
        <span className={cx('leading-snug font-semibold break-words text-ink', compact ? 'read-[13px]' : 'read-[15px]')}>{plainBlock(ask.question)}</span>
      ) : (
        <Markdown text={decision.question} className={cx('md-card', !compact && 'md-card-only')} />
      )}
      {ask?.explanation && <Markdown text={ask.explanation} className="md-card" />}
      {ask?.background && (more || weighty) && <Markdown text={ask.background} className="md-card" />}
      {ask?.background && !weighty && (
        <button type="button" aria-expanded={more} onClick={() => setMore(!more)} className="flex items-center gap-1 self-start read-[12px] leading-[1.35] text-muted hover:text-ink">
          {more ? t('Less') : t('More')}
          <ChevronDown size={13} className={cx('transition-transform', more && 'rotate-180')} />
        </button>
      )}
      {advice && <span className="read-[13px] leading-normal text-muted">{advice}</span>}
    </div>
  )
}
