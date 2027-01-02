// Uniform controls instead of native browser elements: select list (with search for long lists),
// checkbox, time picker, confirmation dialog and tooltips. Look like popovers/menus (Menu.tsx).
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { t } from '@shared/i18n'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, Search } from 'lucide-react'
import { cx } from '../lib/format'
import { Popover } from './Menu'
import { Button, inputCls, Modal } from './ui'

// ---------------------------------------------------------------- Select

export interface SelectOption<T extends string = string> {
  value: T
  label: string
  icon?: ReactNode
  description?: ReactNode
  disabled?: boolean | string
}

/** From this many options on there is a search field. */
const SEARCH_FROM = 10

export function Select<T extends string = string>({
  value,
  onChange,
  options,
  label,
  placeholder = t('Select …'),
  className,
  size = 'md',
  searchable,
  disabled,
  testId,
  width,
  variant = 'field'
}: {
  value: T
  onChange: (v: T) => void
  options: SelectOption<T>[]
  /** Name for screen readers (the visible field label isn't enough because the trigger is a button). */
  label: string
  placeholder?: string
  className?: string
  size?: 'sm' | 'md'
  searchable?: boolean
  disabled?: boolean
  testId?: string
  /** Minimum width of the list; otherwise as wide as the trigger. */
  width?: number
  /** field = like an input field, ghost = only text with an arrow (e.g. project picker below the composer). */
  variant?: 'field' | 'ghost'
}) {
  const btn = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const current = options.find((o) => o.value === value)
  const close = () => {
    setOpen(false)
    // Focus back to the trigger – unless the user clicked elsewhere (e.g. into a text field)
    requestAnimationFrame(() => {
      const a = document.activeElement
      if (!a || a === document.body) btn.current?.focus()
    })
  }
  return (
    <>
      <button
        ref={btn}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={label}
        data-testid={testId}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            setOpen(true)
          }
        }}
        className={cx(
          variant === 'field' ? inputCls : 'rounded-md px-1 py-0.5 outline-none hover:bg-hover focus-visible:bg-hover',
          'flex items-center gap-2 text-left disabled:cursor-not-allowed disabled:opacity-50',
          variant === 'ghost' && 'gap-1.5',
          variant === 'field' && size === 'sm' && 'h-[30px] rounded-lg px-2.5 text-[13px]',
          variant === 'field' && open && 'border-line3 shadow-ring',
          variant === 'ghost' && open && 'bg-hover',
          className
        )}
      >
        {current?.icon && <span className="flex flex-none items-center">{current.icon}</span>}
        <span className={cx('min-w-0 truncate', variant === 'field' && 'flex-1', !current && 'text-faint')}>{current?.label ?? placeholder}</span>
        <ChevronDown size={variant === 'ghost' ? 13 : 14} className="flex-none text-muted" aria-hidden />
      </button>
      {open && btn.current && (
        <SelectList
          anchor={btn.current}
          options={options}
          value={value}
          label={label}
          searchable={searchable ?? options.length >= SEARCH_FROM}
          width={width}
          onPick={(v) => {
            onChange(v)
            close()
          }}
          onClose={() => close()}
          ignore={btn}
        />
      )}
    </>
  )
}

function SelectList<T extends string>(p: {
  anchor: HTMLElement
  options: SelectOption<T>[]
  value: T
  label: string
  searchable: boolean
  width?: number
  onPick: (v: T) => void
  onClose: () => void
  ignore: React.RefObject<HTMLButtonElement | null>
}) {
  const [query, setQuery] = useState('')
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return q ? p.options.filter((o) => o.label.toLowerCase().includes(q) || o.value.toLowerCase().includes(q)) : p.options
  }, [p.options, query])
  const [active, setActive] = useState(() =>
    Math.max(
      0,
      p.options.findIndex((o) => o.value === p.value)
    )
  )
  const list = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const typed = useRef({ text: '', at: 0 })
  const rect = useMemo(() => p.anchor.getBoundingClientRect(), [p.anchor])

  useEffect(() => {
    if (p.searchable) search.current?.focus()
    else list.current?.focus()
  }, [p.searchable])
  // After a search the first matching option is ready (Enter selects it)
  useEffect(() => {
    if (query.trim()) setActive(Math.max(0, shown.findIndex((o) => !o.disabled)))
    else setActive((a) => Math.min(a, Math.max(0, shown.length - 1)))
  }, [shown, query])
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-idx="${active}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [active])

  const step = (dir: 1 | -1, from = active) => {
    for (let i = 1; i <= shown.length; i++) {
      const n = (from + dir * i + shown.length) % shown.length
      if (!shown[n].disabled) return n
    }
    return from
  }
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') setActive(step(1))
    else if (e.key === 'ArrowUp') setActive(step(-1))
    else if (e.key === 'Home') setActive(step(1, -1))
    else if (e.key === 'End') setActive(step(-1, shown.length))
    else if (e.key === 'Enter' || (e.key === ' ' && !p.searchable)) {
      const o = shown[active]
      if (o && !o.disabled) p.onPick(o.value)
    } else if (e.key === 'Tab') p.onClose()
    else if (!p.searchable && e.key.length === 1 && !e.metaKey && !e.ctrlKey) {
      // Typing jumps to the first matching option
      const now = Date.now()
      typed.current = {
        text: (now - typed.current.at < 700 ? typed.current.text : '') + e.key.toLowerCase(),
        at: now
      }
      const i = shown.findIndex((o) => !o.disabled && o.label.toLowerCase().startsWith(typed.current.text))
      if (i >= 0) setActive(i)
      return
    } else return
    e.preventDefault()
  }

  return (
    <Popover
      anchor={{ rect }}
      onClose={p.onClose}
      ignoreRefs={[p.ignore]}
      role="presentation"
      className="flex max-h-[min(360px,60vh)] flex-col p-1"
      style={{ minWidth: Math.max(p.width ?? 0, rect.width) }}
    >
      {p.searchable && (
        <div className="flex flex-none items-center gap-2 border-b border-line-soft px-2 pt-1 pb-1.5">
          <Search size={13} className="text-muted" aria-hidden />
          <input
            ref={search}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKey}
            placeholder={t('Search …')}
            aria-label={t('Search {label}', { label: p.label })}
            aria-controls="select-list"
            aria-activedescendant={shown[active] ? `opt-${active}` : undefined}
            className="h-7 min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-faint"
          />
        </div>
      )}
      <div
        ref={list}
        id="select-list"
        role="listbox"
        aria-label={p.label}
        tabIndex={p.searchable ? -1 : 0}
        aria-activedescendant={shown[active] ? `opt-${active}` : undefined}
        onKeyDown={onKey}
        className="min-h-0 flex-1 overflow-y-auto outline-none"
      >
        {shown.length === 0 && <div className="px-2.5 py-2 text-[13px] text-muted">{t('Nothing found')}</div>}
        {shown.map((o, i) => {
          const selected = o.value === p.value
          return (
            <div
              key={o.value}
              id={`opt-${i}`}
              data-idx={i}
              role="option"
              aria-selected={selected}
              aria-disabled={!!o.disabled || undefined}
              title={typeof o.disabled === 'string' ? o.disabled : undefined}
              onMouseMove={() => !o.disabled && setActive(i)}
              onClick={() => !o.disabled && p.onPick(o.value)}
              className={cx(
                'flex cursor-default items-center gap-2 rounded-lg px-2.5 py-[7px] text-[13.5px]',
                i === active && !o.disabled && 'bg-hover',
                o.disabled && 'opacity-45'
              )}
            >
              {o.icon && <span className="flex flex-none items-center">{o.icon}</span>}
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate">{o.label}</span>
                {o.description && <span className="truncate text-xs text-muted">{o.description}</span>}
              </span>
              {selected && <Check size={14} className="flex-none" aria-hidden />}
            </div>
          )
        })}
      </div>
    </Popover>
  )
}

/** Time in a 15-minute grid (with search: "7:3" finds 07:30); a different stored value stays selectable. */
export function TimeSelect({
  value,
  onChange,
  label = t('Time'),
  className
}: {
  value: string
  onChange: (v: string) => void
  label?: string
  className?: string
}) {
  const options = useMemo(() => {
    const out: SelectOption[] = []
    for (let m = 0; m < 24 * 60; m += 15) {
      const hm = `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
      out.push({ value: hm, label: t('{time}', { time: hm }, 'clock') })
    }
    if (value && !out.some((o) => o.value === value)) out.push({ value, label: t('{time}', { time: value }, 'clock') })
    return out.sort((a, b) => a.value.localeCompare(b.value))
  }, [value])
  return <Select value={value} onChange={onChange} options={options} label={label} className={className} searchable />
}

// ---------------------------------------------------------------- Combobox

/** Free input with a suggestion list (replacement for <input list> + <datalist>): arrows, Enter accepts, Esc closes. */
export function Combobox({
  value,
  onChange,
  suggestions,
  label,
  placeholder
}: {
  value: string
  onChange: (v: string) => void
  suggestions: SelectOption[]
  label: string
  placeholder?: string
}) {
  const input = useRef<HTMLInputElement>(null)
  const uid = useId()
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const q = value.trim().toLowerCase()
  const shown = suggestions.filter((o) => !q || o.value.toLowerCase().includes(q) || o.label.toLowerCase().includes(q)).slice(0, 50)
  const pick = (v: string) => {
    onChange(v)
    setOpen(false)
    setActive(-1)
  }
  return (
    <>
      <input
        ref={input}
        role="combobox"
        aria-label={label}
        aria-expanded={open && shown.length > 0}
        aria-autocomplete="list"
        aria-activedescendant={open && active >= 0 ? `${uid}-${active}` : undefined}
        className={inputCls}
        placeholder={placeholder}
        value={value}
        onChange={(e) => {
          onChange(e.target.value)
          setOpen(true)
          setActive(-1)
        }}
        onClick={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            setOpen(true)
            setActive((a) => Math.min(shown.length - 1, a + 1))
          } else if (e.key === 'ArrowUp') {
            e.preventDefault()
            setActive((a) => Math.max(-1, a - 1))
          } else if (e.key === 'Enter' && open && active >= 0 && shown[active]) {
            e.preventDefault()
            pick(shown[active].value)
          } else if (e.key === 'Escape' && open) {
            e.preventDefault()
            e.stopPropagation()
            setOpen(false)
          } else if (e.key === 'Tab') setOpen(false)
        }}
      />
      {open && shown.length > 0 && input.current && (
        <Popover
          anchor={{ rect: input.current.getBoundingClientRect() }}
          onClose={() => setOpen(false)}
          ignoreRefs={[input]}
          role="presentation"
          className="max-h-[min(300px,50vh)] overflow-y-auto p-1"
          style={{ minWidth: input.current.getBoundingClientRect().width }}
        >
          <div role="listbox" aria-label={label}>
            {shown.map((o, i) => (
              <div
                key={o.value}
                id={`${uid}-${i}`}
                role="option"
                aria-selected={o.value === value}
                onMouseMove={() => setActive(i)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(o.value)}
                className={cx('flex cursor-default items-center gap-2 rounded-lg px-2.5 py-[7px] text-[13.5px]', i === active && 'bg-hover')}
              >
                {o.icon && <span className="flex flex-none items-center">{o.icon}</span>}
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate">{o.label}</span>
                  {o.description && <span className="truncate text-xs text-muted">{o.description}</span>}
                </span>
                {o.value === value && <Check size={14} className="flex-none" aria-hidden />}
              </div>
            ))}
          </div>
        </Popover>
      )}
    </>
  )
}

// ---------------------------------------------------------------- Checkbox

export function Checkbox({
  checked,
  onChange,
  label,
  disabled,
  className,
  testId
}: {
  checked: boolean
  onChange: (v: boolean) => void
  /** Name for screen readers, if there is no visible label next to it. */
  label?: string
  disabled?: boolean
  className?: string
  testId?: string
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      data-testid={testId}
      onClick={(e) => {
        // don't trigger twice inside a <label>
        e.preventDefault()
        onChange(!checked)
      }}
      className={cx(
        'flex h-4 w-4 flex-none items-center justify-center rounded-[5px] border transition-colors outline-none focus-visible:shadow-ring disabled:cursor-not-allowed disabled:opacity-50',
        checked ? 'border-ink bg-ink text-surface' : 'border-line3 bg-surface hover:border-muted',
        className
      )}
    >
      {checked && <Check size={11} strokeWidth={3} aria-hidden />}
    </button>
  )
}

// ---------------------------------------------------------------- Radio

/** Group for radios: arrow keys select the next/previous option (like native radios). */
export function RadioGroup({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={className}
      onKeyDown={(e) => {
        const dir = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0
        if (!dir) return
        const radios = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role=radio]:not(:disabled)'))
        const i = radios.findIndex((r) => r === document.activeElement)
        const next = radios[(i + dir + radios.length) % radios.length]
        if (!next) return
        e.preventDefault()
        next.focus()
        next.click()
      }}
    >
      {children}
    </div>
  )
}

/** Round radio button; belongs in a RadioGroup. */
export function Radio({ checked, onSelect, label, className }: { checked: boolean; onSelect: () => void; label?: string; className?: string }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      aria-label={label}
      tabIndex={checked ? 0 : -1}
      onClick={(e) => {
        e.preventDefault()
        onSelect()
      }}
      className={cx(
        'flex h-4 w-4 flex-none items-center justify-center rounded-full border outline-none transition-colors focus-visible:shadow-ring',
        checked ? 'border-ink' : 'border-line3 bg-surface hover:border-muted',
        className
      )}
    >
      {checked && <span className="h-2 w-2 rounded-full bg-ink" />}
    </button>
  )
}

// ---------------------------------------------------------------- Confirm

interface ConfirmRequest {
  text: ReactNode
  title?: string
  confirmLabel?: string
  cancelLabel?: string
  danger?: boolean
  /** Enter cancels: for questions nobody should click away */
  cancelFirst?: boolean
  /** null = closed without an answer */
  resolve: (ok: boolean | null) => void
}
let pushConfirm: ((r: ConfirmRequest) => void) | null = null

/** Replacement for window.confirm: its own dialog, returns true on "Confirm". */
export const confirmDialog = (text: ReactNode, opts: { title?: string; confirmLabel?: string; danger?: boolean; cancelFirst?: boolean } = {}): Promise<boolean> => choiceDialog(text, opts).then((ok) => !!ok)

/** Two answers that both go on (true/false); closing the dialog is neither (null). */
export function choiceDialog(text: ReactNode, opts: Omit<ConfirmRequest, 'text' | 'resolve'> = {}): Promise<boolean | null> {
  return new Promise((resolve) => {
    if (!pushConfirm) return resolve(null)
    pushConfirm({ text, ...opts, resolve })
  })
}

/** Mount once in App. */
export function ConfirmHost() {
  const [req, setReq] = useState<ConfirmRequest | null>(null)
  const back = useRef<HTMLElement | null>(null)
  useEffect(() => {
    pushConfirm = (r) => {
      back.current = document.activeElement as HTMLElement | null
      // A question still open counts as cancelled
      setReq((prev) => {
        prev?.resolve(null)
        return r
      })
    }
    return () => {
      pushConfirm = null
    }
  }, [])
  if (!req) return null
  const done = (ok: boolean | null) => {
    req.resolve(ok)
    setReq(null)
    // Focus back to the trigger
    requestAnimationFrame(() => back.current?.focus?.())
  }
  return (
    <>
      <Modal
        title={req.title ?? t('Please confirm')}
        onClose={() => done(null)}
        width={420}
        confirm
        footer={
          <>
            <Button data-autofocus={req.cancelFirst || undefined} onClick={() => done(false)}>
              {req.cancelLabel ?? t('Cancel')}
            </Button>
            <Button variant={req.danger ? 'danger' : 'primary'} data-autofocus={!req.cancelFirst || undefined} onClick={() => done(true)}>
              {req.confirmLabel ?? t('Confirm')}
            </Button>
          </>
        }
      >
        <div className="text-[14px] leading-normal text-ink2">{req.text}</div>
      </Modal>
    </>
  )
}

// ---------------------------------------------------------------- Tooltips

/**
 * Replaces native title tooltips app-wide: on hover, title is moved into data-tip (the browser then
 * shows nothing) and a custom tooltip appears after a short delay, also on keyboard focus.
 */
export function TooltipLayer() {
  const [tip, setTip] = useState<{ text: string; rect: DOMRect } | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    // If React removes a title (e.g. button active again), the moved text has to go too
    const origRemove = Element.prototype.removeAttribute
    Element.prototype.removeAttribute = function (this: Element, name: string) {
      if (name === 'title') {
        origRemove.call(this, 'data-tip')
        if (shownFor === this) hide()
      }
      return origRemove.call(this, name)
    }
    let shownFor: Element | null = null
    const take = (el: Element | null): HTMLElement | null => {
      const tgt = el instanceof Element ? (el.closest('[title],[data-tip]') as HTMLElement | null) : null
      if (!tgt) return null
      const title = tgt.getAttribute('title')
      if (title !== null) {
        if (title) tgt.setAttribute('data-tip', title)
        else origRemove.call(tgt, 'data-tip')
        // Use the original: the patch above would delete data-tip again right away
        origRemove.call(tgt, 'title')
      }
      return tgt.getAttribute('data-tip') ? tgt : null
    }
    const show = (tgt: HTMLElement, delay: number) => {
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(() => {
        shownFor = tgt
        setTip({ text: tgt.getAttribute('data-tip') ?? '', rect: tgt.getBoundingClientRect() })
        // If the element disappears (e.g. a button is swapped), no mouseout comes anymore: close the tip ourselves
        const watch = setInterval(() => {
          if (shownFor !== tgt) clearInterval(watch)
          else if (!tgt.isConnected) {
            clearInterval(watch)
            hide()
          }
        }, 250)
      }, delay)
    }
    function hide() {
      if (timer.current) clearTimeout(timer.current)
      shownFor = null
      setTip(null)
    }
    const over = (e: MouseEvent) => {
      const tgt = take(e.target as Element)
      if (tgt) show(tgt, 450)
      else hide()
    }
    const focus = (e: FocusEvent) => {
      const tgt = take(e.target as Element)
      if (tgt && (e.target as HTMLElement).matches?.(':focus-visible')) show(tgt, 300)
    }
    window.addEventListener('mouseover', over, true)
    window.addEventListener('focusin', focus, true)
    window.addEventListener('focusout', hide, true)
    window.addEventListener('mousedown', hide, true)
    window.addEventListener('scroll', hide, true)
    window.addEventListener('keydown', hide, true)
    return () => {
      Element.prototype.removeAttribute = origRemove
      window.removeEventListener('mouseover', over, true)
      window.removeEventListener('focusin', focus, true)
      window.removeEventListener('focusout', hide, true)
      window.removeEventListener('mousedown', hide, true)
      window.removeEventListener('scroll', hide, true)
      window.removeEventListener('keydown', hide, true)
    }
  }, [])
  if (!tip || !tip.text) return null
  return createPortal(<TooltipBubble text={tip.text} rect={tip.rect} />, document.body)
}

function TooltipBubble({ text, rect }: { text: string; rect: DOMRect }) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const w = el.offsetWidth
    const h = el.offsetHeight
    let top = rect.bottom + 6
    if (top + h > window.innerHeight - 6) top = rect.top - h - 6
    const left = Math.min(window.innerWidth - w - 6, Math.max(6, rect.left + rect.width / 2 - w / 2))
    setPos({ left, top })
  }, [rect, text])
  return (
    <div
      ref={ref}
      role="tooltip"
      className="pointer-events-none fixed z-[200] max-w-[320px] rounded-md bg-ink px-2 py-1 text-[12px] leading-snug whitespace-pre-line text-surface shadow-[0_4px_14px_rgba(0,0,0,0.18)]"
      style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999 }}
    >
      {text}
    </div>
  )
}
