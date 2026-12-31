import type { ReactNode } from 'react'
import { Maximize, Minus, Plus } from 'lucide-react'
import { t } from '@shared/i18n'

/** Quiet zoom buttons in the bottom right corner of the content */
export function ZoomBar({ z, fit, onIn, onOut, onReset, onFit }: { z: number; fit: boolean; onIn: () => void; onOut: () => void; onReset: () => void; onFit: () => void }) {
  const btn = (label: string, keys: string, onClick: () => void, children: ReactNode, pressed?: boolean) => (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      data-tip={keys ? `${label} (${keys})` : label}
      onClick={onClick}
      className={`flex h-6 min-w-6 items-center justify-center rounded-md px-1 text-[12px] tabular-nums hover:bg-hover hover:text-ink ${pressed ? 'text-ink' : 'text-muted'}`}
    >
      {children}
    </button>
  )
  return (
    <div
      role="group"
      aria-label={t('Zoom')}
      data-zoom-bar
      className="absolute right-3 bottom-4 z-20 flex items-center rounded-lg border border-line2 bg-pop p-0.5 opacity-75 shadow-[0_2px_8px_rgba(0,0,0,0.10)] transition-opacity focus-within:opacity-100 hover:opacity-100"
    >
      {btn(t('Zoom out'), '⌘−', onOut, <Minus size={13} />)}
      {btn(t('Original size'), '⌘0', onReset, `${Math.round(z * 100)} %`)}
      {btn(t('Zoom in'), '⌘+', onIn, <Plus size={13} />)}
      {btn(t('Fit'), '', onFit, <Maximize size={12} />, fit)}
    </div>
  )
}
