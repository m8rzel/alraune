import { ChevronDown } from 'lucide-react'
import { t } from '@shared/i18n'
import { cx } from '../lib/format'

/** Quiet button that shows or hides the rest of a text; label = fixed name instead of "More"/"Less". */
export function MoreToggle({ open, onToggle, label }: { open: boolean; onToggle: () => void; label?: string }) {
  return (
    <button type="button" aria-expanded={open} onClick={onToggle} className="flex items-center gap-1 self-start read-[12px] leading-[1.35] text-muted hover:text-ink">
      {label ?? (open ? t('Less') : t('More'))}
      <ChevronDown size={13} className={cx('transition-transform', open && 'rotate-180')} />
    </button>
  )
}
