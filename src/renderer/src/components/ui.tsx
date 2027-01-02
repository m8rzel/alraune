// Small basic building blocks in the style of the design boards.
import { useEffect, useRef, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { t } from '@shared/i18n'
import { X } from 'lucide-react'
import { createPortal } from 'react-dom'
import type { HarnessId, ThreadStatus } from '@shared/types'
import { HARNESS_LABELS } from '@shared/types'
import { cx, initials, projectTint } from '../lib/format'
import { escapeCloses, FOCUSABLE, trapTarget } from '../lib/focusTrap'
import { PREF, usePref } from '../lib/prefs'
import { useProjectImage } from '../lib/projectIcons'
import { HarnessLogo } from './HarnessLogo'
import { PROJECT_SYMBOLS } from './project-symbols'

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger'
export function Button({
  variant = 'secondary',
  size = 'md',
  className,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: 'sm' | 'md' }) {
  return (
    <button
      {...rest}
      className={cx(
        'inline-flex items-center justify-center gap-1.5 whitespace-nowrap font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50',
        size === 'sm' ? 'h-[30px] rounded-lg px-3 text-[13px]' : 'h-[34px] rounded-[9px] px-3.5 text-[13px]',
        variant === 'primary' && 'bg-ink text-surface hover:opacity-90',
        variant === 'secondary' && 'border border-line3 bg-surface text-ink hover:bg-hover',
        variant === 'ghost' && 'bg-transparent text-muted hover:bg-hover hover:text-ink',
        variant === 'danger' && 'border border-[#F1D2CD] bg-danger-bg text-danger hover:bg-[#FBEAE8]',
        className
      )}
    />
  )
}

export function IconButton({ label, className, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button
      aria-label={label}
      title={label}
      {...rest}
      className={cx('no-drag flex h-8 w-8 items-center justify-center rounded-lg text-text2 transition-colors hover:bg-hover hover:text-ink disabled:opacity-40', className)}
    >
      {children}
    </button>
  )
}

export function ProjectIcon({ name, color, size = 24, id }: { name: string; color?: string | null; size?: number; id?: string }) {
  const t = projectTint(color)
  const [symbols] = usePref<Record<string, string>>(PREF.projectSymbols, {})
  const choice = id ? symbols[id] : undefined
  const Sym = choice ? PROJECT_SYMBOLS[choice] : undefined
  const image = useProjectImage(choice ? undefined : id)
  if (image) return <img src={image} alt="" draggable={false} className="flex-none object-contain" style={{ width: size, height: size, borderRadius: size >= 24 ? 6 : 5 }} />
  return (
    <span
      className="flex flex-none items-center justify-center font-semibold"
      style={{ width: size, height: size, borderRadius: size >= 24 ? 6 : 5, background: t.bg, color: t.fg, fontSize: size >= 24 ? 10 : 9.5 }}
    >
      {Sym ? <Sym size={Math.round(size * 0.6)} strokeWidth={2} /> : initials(name)}
    </span>
  )
}

/** Harness with initials and name as a small badge. */
export function HarnessBadge({ harness, title, size = 'sm' }: { harness: HarnessId | string; title?: string; size?: 'sm' | 'md' }) {
  return (
    <span
      title={title}
      className={cx(
        'inline-flex flex-none items-center gap-1 whitespace-nowrap border border-line bg-raised text-text2',
        size === 'sm' ? 'rounded-[6px] py-px pr-1.5 pl-[3px] text-[11px]' : 'rounded-full py-[3px] pr-[9px] pl-1 text-xs font-medium'
      )}
    >
      <HarnessLogo harness={harness} size={16} className="border-0 bg-transparent" />
      {HARNESS_LABELS[harness as HarnessId] ?? harness}
    </span>
  )
}

export function HarnessTile({ harness, size = 28 }: { harness: string; size?: number }) {
  return <HarnessLogo harness={harness} size={size} />
}

export function ProgressRing({ value, color = 'var(--c-text2)', size = 16, spin = false }: { value: number; color?: string; size?: number; spin?: boolean }) {
  const r = 9
  const c = 2 * Math.PI * r
  const v = Math.min(1, Math.max(0.04, value))
  const ring = (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" strokeWidth="2.6" strokeLinecap="round" className="flex-none" aria-hidden>
      <circle cx="12" cy="12" r={r} stroke="var(--c-line)" />
      <circle cx="12" cy="12" r={r} stroke={color} strokeDasharray={`${c * v} ${c}`} transform="rotate(-90 12 12)" />
    </svg>
  )
  // Rotating via an HTML wrapper: an animation directly on the <svg> makes Chromium redraw every frame (measured ~5 % CPU per
  // running thread in the renderer), the wrapper runs on the compositor
  if (!spin) return ring
  return <span className="inline-flex flex-none animate-spin-slow will-change-transform" aria-hidden>{ring}</span>
}

export function StatusIcon({ status }: { status: ThreadStatus }) {
  switch (status) {
    case 'needs_you':
      return <span className="mt-0.5 box-border h-4 w-4 flex-none rounded-full border-2 border-[#D97706]" />
    case 'failed':
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--c-err)" strokeWidth="2.2" className="mt-0.5 flex-none" aria-hidden>
          <circle cx="12" cy="12" r="9" />
          <path d="M9 9l6 6M15 9l-6 6" strokeLinecap="round" />
        </svg>
      )
    case 'running':
      return (
        <span className="mt-0.5 flex-none">
          <ProgressRing value={0.25} color="var(--c-muted)" spin />
        </span>
      )
    case 'queued':
      return <span className="mt-0.5 box-border h-4 w-4 flex-none rounded-full border-[1.5px] border-dashed border-[#B5B2AA]" />
    case 'stopped':
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--c-faint)" strokeWidth="2.2" className="mt-0.5 flex-none" aria-hidden>
          <circle cx="12" cy="12" r="9" />
          <path d="M10 9v6M14 9v6" strokeLinecap="round" />
        </svg>
      )
    case 'review':
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#7A5BD6" strokeWidth="2.2" className="mt-0.5 flex-none" aria-hidden>
          <circle cx="12" cy="12" r="9" />
          <path d="M8 12l3 3 5-6" />
        </svg>
      )
    case 'reminder':
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#3559B8" strokeWidth="2.2" className="mt-0.5 flex-none" aria-hidden>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3 2" strokeLinecap="round" />
        </svg>
      )
    case 'done':
      return (
        <span className="mt-0.5 flex h-4 w-4 flex-none items-center justify-center rounded-full bg-[#8A8985] text-[10px] text-white">
          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="3.2" aria-hidden>
            <path d="M5 12l5 5 9-10" />
          </svg>
        </span>
      )
  }
}

export function Modal({
  title,
  onClose,
  children,
  width = 480,
  height,
  bare,
  footer,
  confirm
}: {
  title: ReactNode
  onClose: () => void
  children: ReactNode
  width?: number
  /** Fixed height (capped to the window), e.g. for settings dialogs with navigation; number in px or CSS length. */
  height?: number | string
  /** Without header and padding: the content builds its own layout (the title remains for screen readers). */
  bare?: boolean
  footer?: ReactNode
  /** Confirmation dialog (controls.tsx): takes precedence on Escape; the marker sits on the dialog itself because it lives in the portal */
  confirm?: boolean
}) {
  const ref = useRef<HTMLDivElement>(null)
  // Focus: if the content only arrives later (loading), focus sits on the dialog itself – not behind it.
  // On closing, back to the triggering element.
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const t = window.setTimeout(() => {
      if (ref.current && !ref.current.contains(document.activeElement)) ref.current.focus()
    }, 0)
    return () => {
      window.clearTimeout(t)
      if (opener?.isConnected) opener.focus()
    }
  }, [])
  // Callers pass a new onClose on every render. Registering again each time would put this listener behind the one of
  // an open list (Escape then closes both) and move the focus back to the first field while the user is typing.
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Tab stays in the topmost dialog
      if (e.key === 'Tab' && ref.current) {
        const dialogs = document.querySelectorAll('[role="dialog"]')
        if (dialogs[dialogs.length - 1] !== ref.current) return
        const items = Array.from(ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.offsetParent !== null || el === document.activeElement)
        const next = trapTarget(items.length, items.indexOf(document.activeElement as HTMLElement), e.shiftKey)
        if (next === null) return
        e.preventDefault()
        if (next !== 'none') items[next].focus()
        return
      }
      if (e.key === 'Escape') {
        // An open confirmation dialog (controls.tsx) takes precedence over the dialog underneath; an open select list or
        // a popover (its own portal layer) closes first; otherwise only the topmost dialog (e.g. a confirmation above the settings)
        const dialogs = document.querySelectorAll('[role="dialog"]')
        const closes = escapeCloses({
          isTopmost: dialogs[dialogs.length - 1] === ref.current,
          confirmOpen: !!document.querySelector('[data-confirm]'),
          selfIsConfirm: !!ref.current?.closest('[data-confirm]'),
          foreignPopover: Array.from(document.querySelectorAll('[data-popover-layer]')).some((l) => !ref.current?.contains(l))
        })
        if (!closes) return
        e.stopPropagation()
        closeRef.current()
      }
    }
    window.addEventListener('keydown', onKey, true)
    const first = ref.current?.querySelector<HTMLElement>('input, textarea, button[aria-haspopup="listbox"], button[data-autofocus]')
    first?.focus()
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
  // Portal: otherwise an ancestor with transform (virtual message list) breaks the fixed positioning
  return createPortal(
    <div className={cx('fixed inset-0 z-50 flex justify-center bg-[rgba(20,19,18,0.36)] animate-fade-in', height ? 'items-center' : 'items-start pt-[12vh]')} onMouseDown={onClose}>
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        data-confirm={confirm ? '' : undefined}
        tabIndex={-1}
        aria-label={typeof title === 'string' ? title : undefined}
        className={cx('flex flex-col overflow-hidden outline-none rounded-2xl border border-line2 bg-pop shadow-[0_24px_60px_rgba(0,0,0,0.22)] animate-pop-in', height ? 'max-h-[calc(100vh-48px)]' : 'max-h-[76vh]')}
        style={{ width, maxWidth: 'calc(100vw - 48px)', height }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        {bare ? (
          children
        ) : (
          <>
        <div className="flex items-center gap-2 px-5 pt-4 pb-2">
          <h2 className="m-0 text-[15px] font-medium">{title}</h2>
          <IconButton label={t('Close')} className="ml-auto -mr-2 h-7 w-7" onClick={onClose}>
            <X size={15} />
          </IconButton>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-4">{children}</div>
        {footer && <div className="flex items-center justify-end gap-2 border-t border-line-soft bg-raised px-5 py-3">{footer}</div>}
          </>
        )}
      </div>
    </div>,
    document.body
  )
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="flex min-w-0 flex-1 flex-col gap-1.5 text-[13px]">
      <span className="font-medium text-ink2">{label}</span>
      {children}
      {hint && <span className="text-xs text-muted">{hint}</span>}
    </label>
  )
}

export const inputCls =
  'h-9 w-full rounded-[9px] border border-line2 bg-surface px-3 text-[14px] text-ink outline-none transition-shadow placeholder:text-faint focus:border-line3 focus:shadow-ring'
export const textareaCls =
  'w-full resize-none rounded-[10px] border border-line2 bg-surface px-3 py-2 text-[14px] leading-[1.55] text-ink outline-none transition-shadow placeholder:text-faint focus:border-line3 focus:shadow-ring'

export function Empty({ title, children, icon }: { title: string; children?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-line3 px-5 py-6 text-center">
      {icon && <span className="text-faint">{icon}</span>}
      <span className="text-[13px] font-medium text-ink2">{title}</span>
      {children && <span className="max-w-[320px] text-[13px] leading-normal text-muted">{children}</span>}
    </div>
  )
}

export function Chip({ children, bg = 'var(--c-hover)', fg = 'var(--c-text2)', className }: { children: ReactNode; bg?: string; fg?: string; className?: string }) {
  return (
    <span className={cx('inline-flex items-center whitespace-nowrap rounded-md px-[7px] py-0.5 text-[11px] font-semibold', className)} style={{ background: bg, color: fg }}>
      {children}
    </span>
  )
}

export function Pill({ children, bg, fg }: { children: ReactNode; bg: string; fg: string }) {
  return (
    <span className="inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium" style={{ background: bg, color: fg }}>
      {children}
    </span>
  )
}

export function Spinner({ size = 14 }: { size?: number }) {
  return <ProgressRing value={0.3} color="var(--c-faint)" size={size} spin />
}

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      role="switch"
      aria-checked={checked}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cx('relative h-[18px] w-[30px] flex-none rounded-full transition-colors disabled:opacity-50', checked ? 'bg-accent' : 'bg-line3')}
    >
      <span className={cx('absolute top-[2px] h-[14px] w-[14px] rounded-full bg-white shadow transition-[left]', checked ? 'left-[14px]' : 'left-[2px]')} />
    </button>
  )
}
