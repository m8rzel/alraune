import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowUp, Plus } from 'lucide-react'
import { cx } from '../lib/format'

interface Props {
  placeholder: string
  onSend: (text: string) => Promise<unknown> | unknown
  busy?: boolean
  onStop?: () => void
  disabled?: boolean
  size?: 'lg' | 'md' | 'sm'
  /** Zusatzinhalt unter dem Textfeld (Startseite). */
  toolbar?: ReactNode
  autoFocus?: boolean
  initial?: string
}

/** Eingabefeld: Enter sendet, Shift+Enter bricht um, während der Arbeit wird der Knopf zum Stopp. */
export function Composer({ placeholder, onSend, busy, onStop, disabled, size = 'md', toolbar, autoFocus, initial }: Props) {
  const [text, setText] = useState(initial ?? '')
  const ref = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = '0px'
    el.style.height = Math.min(220, el.scrollHeight) + 'px'
  }, [text])
  useEffect(() => {
    if (autoFocus) ref.current?.focus()
  }, [autoFocus])
  useEffect(() => {
    if (initial !== undefined) setText(initial)
  }, [initial])

  const send = async () => {
    const t = text.trim()
    if (!t || disabled) return
    setText('')
    const res = await onSend(t)
    if (res === false) setText(t)
  }

  const showStop = busy && onStop && !text.trim()
  const btn = (
    <button
      aria-label={showStop ? 'Stoppen' : 'Senden'}
      title={showStop ? 'Stoppen' : 'Senden (Enter)'}
      disabled={!showStop && (!text.trim() || disabled)}
      onClick={() => (showStop ? onStop?.() : void send())}
      className={cx(
        'flex flex-none items-center justify-center bg-ink transition-[opacity,background] hover:bg-black disabled:opacity-25',
        size === 'sm' ? 'h-7 w-7 rounded-lg' : 'h-8 w-8 rounded-[9px]'
      )}
    >
      {showStop ? <span className="h-[9px] w-[9px] rounded-[2px] bg-white" /> : <ArrowUp size={15} strokeWidth={2.4} color="#fff" />}
    </button>
  )

  const textarea = (
    <textarea
      ref={ref}
      rows={1}
      value={text}
      disabled={disabled}
      aria-label={placeholder}
      placeholder={placeholder}
      onChange={(e) => setText(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
          e.preventDefault()
          void send()
        }
      }}
      className={cx(
        'min-w-0 flex-1 resize-none border-0 bg-transparent text-ink outline-none placeholder:text-faint disabled:cursor-not-allowed',
        size === 'lg' ? 'py-0.5 text-[16px] leading-[1.5]' : size === 'md' ? 'py-[5px] text-[15px] leading-[1.45]' : 'py-[5px] text-[14px] leading-[1.4]'
      )}
    />
  )

  if (size === 'lg') {
    return (
      <div className="flex flex-col gap-[18px] rounded-[18px] border border-[#E3E1DB] bg-white pt-3.5 pr-3.5 pb-2.5 pl-4 shadow-[0_4px_16px_rgba(0,0,0,0.04)] transition-shadow focus-within:border-[#D6D3CC] focus-within:shadow-[0_4px_20px_rgba(0,0,0,0.07)]">
        {textarea}
        <div className="flex items-center gap-3">
          <Plus size={20} strokeWidth={1.6} className="text-[#4A4945]" />
          <div className="ml-auto flex items-center gap-3">
            {toolbar}
            {btn}
          </div>
        </div>
      </div>
    )
  }
  return (
    <div
      className={cx(
        'flex items-end gap-2.5 border border-[#E3E1DB] bg-white transition-shadow focus-within:border-[#D6D3CC]',
        size === 'md' ? 'rounded-2xl py-2.5 pr-2.5 pl-3 shadow-[0_2px_8px_rgba(0,0,0,0.04)] focus-within:shadow-[0_2px_14px_rgba(0,0,0,0.07)]' : 'rounded-[14px] py-2 pr-2 pl-3'
      )}
    >
      <span className={cx('flex w-6 flex-none justify-center text-[#4A4945]', size === 'md' ? 'pb-1.5' : 'pb-1')}>
        <Plus size={size === 'md' ? 20 : 18} strokeWidth={1.6} />
      </span>
      {textarea}
      {btn}
    </div>
  )
}
