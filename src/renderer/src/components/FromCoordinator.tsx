// Coordinator message in a thread (start task or thread_message): on the right like an input, but
// marked as "from the coordinator". If it passed along the user's words (meta.userWords), they can be expanded.
// Below it the delivery status (meta.delivery), if the message came during a run.
import { useState } from 'react'
import { t } from '@shared/i18n'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { hideInternalIds } from '@shared/notice-text'
import { userWordsOf } from '@shared/thread-routing'
import type { Message } from '@shared/types'
import { BrandMark } from './BrandMark'
import { DeliveryNote } from './DeliveryNote'
import { Markdown } from './Markdown'

export function FromCoordinator({ m, content }: { m: Message; content: string }) {
  const words = userWordsOf(m.meta)
  const [open, setOpen] = useState(false)
  return (
    <div className="flex max-w-[520px] flex-col items-end gap-1.5" data-testid="from-coordinator">
      <span className="flex items-center gap-1 read-[12px] leading-[1.35] text-faint">
        <BrandMark size={11} className="text-faint" /> {t('from the coordinator')}
      </span>
      <div className="selectable rounded-[18px] border border-line bg-raised px-4 py-[11px] read-[15px] leading-[1.55] break-words">
        <Markdown text={hideInternalIds(content)} linkTitles />
      </div>
      {/* Sent during a run: delivery status as with the user's messages */}
      <DeliveryNote meta={m.meta} />
      {words && (
        <div className="flex flex-col items-end gap-1">
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            className="flex items-center gap-0.5 rounded read-[12px] leading-[1.35] text-faint transition-colors hover:text-ink"
          >
            {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />} {t('Your words')}
          </button>
          {open && (
            <div className="selectable max-w-[480px] border-r-2 border-line pr-3 text-right read-[13px] leading-[1.5] whitespace-pre-wrap text-muted">{words}</div>
          )}
        </div>
      )}
    </div>
  )
}
