import { useEffect, useState } from 'react'
import { t } from '@shared/i18n'
import { X } from 'lucide-react'
import { dismiss, subscribeToasts, type ToastItem } from '../lib/toast'
import { cx } from '../lib/format'

export function Toasts() {
  const [items, setItems] = useState<ToastItem[]>([])
  useEffect(() => subscribeToasts(setItems), [])
  return (
    <div className="pointer-events-none fixed bottom-5 left-1/2 z-[60] flex -translate-x-1/2 flex-col items-center gap-2" aria-live="polite">
      {items.map((item) => (
        <div
          key={item.id}
          className={cx(
            'pointer-events-auto flex max-w-[480px] items-center gap-3 rounded-xl px-4 py-2.5 text-[13px] shadow-[0_8px_24px_rgba(0,0,0,0.14)] animate-pop-in',
            // Error toast: in dark mode the error color is semi-transparent → opaque surface underneath, otherwise the content shows through
            item.kind === 'error' ? 'border border-danger/25 bg-surface bg-[linear-gradient(var(--color-danger-bg),var(--color-danger-bg))] text-danger' : 'bg-ink text-surface'
          )}
        >
          <span>{item.text}</span>
          {item.action && (
            <button
              className="font-medium underline underline-offset-2"
              onClick={() => {
                item.action?.run()
                dismiss(item.id)
              }}
            >
              {item.action.label}
            </button>
          )}
          <button aria-label={t('Close')} className="opacity-60 hover:opacity-100" onClick={() => dismiss(item.id)}>
            <X size={13} />
          </button>
        </div>
      ))}
    </div>
  )
}
