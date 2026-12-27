// Building blocks of Runa's views: leaf, blue button, switch with a few choices, choice inside a sentence.
import { useId, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { cx } from '../../lib/format'
import { MenuButton, Popover, type MenuEntry } from '../Menu'
import type { FigureLeaf } from './figure'

const LEAF: Record<FigureLeaf, string> = { work: '#3fae62', calm: '#a9bcae', wait: '#f0b429', done: '#3e63ff' }

export function LeafIcon({ leaf, size = 20, className }: { leaf: FigureLeaf; size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden className={cx('flex-none', className)}>
      <path d="M4 20C2.5 9.5 9 3 21 3c0 12.5-6.5 18.5-17 17z" fill={LEAF[leaf]} />
      <path d="M4 20L14 10" stroke="rgba(0,0,0,.18)" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  )
}

/** In Runa's views the main button is blue like her flower. */
export function RunaButton({ kind = 'plain', big, className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { kind?: 'blue' | 'plain' | 'lilac'; big?: boolean }) {
  return (
    <button
      type="button"
      {...rest}
      className={cx(
        'inline-flex items-center justify-center gap-2 transition-[filter,background-color] disabled:cursor-not-allowed disabled:opacity-50',
        big ? 'min-h-[46px] rounded-[14px] px-4 text-[15px] font-semibold' : 'min-h-9 rounded-[10px] px-3.5 text-[13px]',
        kind === 'blue' && 'bg-accent font-semibold text-accent-fg enabled:hover:brightness-110',
        kind === 'plain' && 'border border-line2 bg-surface font-medium text-ink enabled:hover:bg-hover',
        kind === 'lilac' && 'bg-runa2 font-semibold text-ink enabled:hover:brightness-95 dark:enabled:hover:brightness-110',
        className
      )}
    />
  )
}

export function Segmented<T extends string | number>({ label, value, options, onChange, lilac }: { label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; lilac?: boolean }) {
  return (
    <div role="radiogroup" aria-label={label} className={cx('grid gap-1 rounded-xl p-1', lilac ? 'bg-runa2' : 'bg-active')} style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          onClick={() => onChange(o.value)}
          className={cx('min-h-9 rounded-[9px] text-[13px] font-semibold text-ink', o.value === value ? 'bg-surface' : 'hover:bg-surface/40')}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** A value in running text that opens a list. */
export function Pick<T extends string | number>({ label, value, options, onChange, className }: { label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; className?: string }) {
  const items: MenuEntry[] = options.map((o) => ({ id: String(o.value), label: o.label, checked: o.value === value, onSelect: () => onChange(o.value) }))
  return (
    <MenuButton label={label} items={items} width={240} className={cx('rounded-md text-right font-semibold text-ink underline decoration-line3 decoration-dotted underline-offset-4 hover:decoration-ink', className)}>
      {options.find((o) => o.value === value)?.label ?? String(value)}
    </MenuButton>
  )
}

const chip = 'inline rounded-[10px] bg-runa box-decoration-clone px-2.5 py-0.5 text-left text-runa-ink hover:bg-runa2'

/** Blank in the sentence of a task: opens a list or a small form. */
export function Blank({ label, text, items, children }: { label: string; text: string; items?: MenuEntry[]; children?: (close: () => void) => ReactNode }) {
  const btn = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const id = useId()
  if (items)
    return (
      <MenuButton label={label} items={items} width={280} className={chip}>
        {text}
      </MenuButton>
    )
  return (
    <>
      <button ref={btn} type="button" id={id} aria-label={`${label}: ${text}`} aria-haspopup="dialog" aria-expanded={open} className={chip} onClick={() => setOpen((v) => !v)}>
        {text}
      </button>
      {open && btn.current && (
        <Popover anchor={{ rect: btn.current.getBoundingClientRect() }} onClose={() => setOpen(false)} ignoreRefs={[btn]} label={label} className="w-[420px] p-3">
          {children?.(() => setOpen(false))}
        </Popover>
      )}
    </>
  )
}
