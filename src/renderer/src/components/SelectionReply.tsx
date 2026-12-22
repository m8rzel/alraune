// Auf markierten Text antworten wie bei claude.ai: Text im Verlauf markieren, darüber erscheint ein kleines Eingabefeld.
// Enter schickt die Antwort mit der Stelle als Zitat. Das Feld nimmt sich den Fokus nicht, damit ⌘C weiter die Auswahl
// kopiert; Lostippen landet trotzdem darin.
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { ArrowUp, Mic } from 'lucide-react'
import { t } from '@shared/i18n'
import { cx } from '../lib/format'
import { display } from '../lib/dictation'
import { replyToSelection } from '../lib/quote'
import { useDictation } from './Composer'

const HIGHLIGHT = 'reply-selection'
const WIDTH = 320
const GAP = 8

interface Picked {
  range: Range
  text: string
}

/** Markierter Text im Verlauf; null, wenn nichts oder etwas anderes (Eingabefeld, andere Spalte) markiert ist. */
function pickSelection(root: HTMLElement): Picked | null {
  const sel = window.getSelection()
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null
  const range = sel.getRangeAt(0)
  if (!root.contains(range.commonAncestorContainer)) return null
  const start = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement
  if (!start?.closest('.md, .selectable')) return null
  const text = sel.toString()
  return text.trim() ? { range: range.cloneRange(), text } : null
}

export function SelectionReply({ scrollRef, onSend }: { scrollRef: RefObject<HTMLElement | null>; onSend: (text: string) => Promise<unknown> | unknown }) {
  const [picked, setPicked] = useState<Picked | null>(null)
  const [text, setText] = useState('')
  const box = useRef<HTMLDivElement>(null)
  const textRef = useRef(text)
  textRef.current = text
  const openRef = useRef(false)
  openRef.current = !!picked

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    // Erst nach dem Ereignis lesen: ein Klick in die Auswahl hebt sie erst danach auf
    const read = () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        const next = scrollRef.current && pickSelection(scrollRef.current)
        if (next) setPicked(next)
      }, 0)
    }
    const onDown = (e: MouseEvent) => {
      // Rechtsklick und Umschalt-Klick arbeiten mit der Auswahl weiter; angefangene Antwort nicht durch einen Klick daneben verlieren
      if (e.button !== 0 || e.shiftKey || !openRef.current || box.current?.contains(e.target as Node) || textRef.current.trim()) return
      // Neben dem Text (user-select: none) hebt der Browser die Auswahl nicht selbst auf
      window.getSelection()?.removeAllRanges()
      setPicked(null)
    }
    const onUp = (e: MouseEvent) => {
      if (e.button === 0 && !box.current?.contains(e.target as Node)) read()
    }
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.shiftKey && /^(Arrow|Home|End|Page)/.test(e.key) && !box.current?.contains(e.target as Node)) read()
    }
    window.addEventListener('mousedown', onDown, true)
    window.addEventListener('mouseup', onUp, true)
    window.addEventListener('keyup', onKeyUp, true)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('mousedown', onDown, true)
      window.removeEventListener('mouseup', onUp, true)
      window.removeEventListener('keyup', onKeyUp, true)
    }
  }, [scrollRef])

  if (!picked) return null
  const close = () => {
    window.getSelection()?.removeAllRanges()
    setPicked(null)
    setText('')
  }
  const send = async (reply: string) => {
    close()
    const res = await onSend(replyToSelection(picked.text, reply))
    // Nicht angekommen: Feld mit der Antwort wieder zeigen
    if (res === false) {
      setPicked(picked)
      setText(reply)
    }
  }
  return <ReplyBox boxRef={box} scrollRef={scrollRef} picked={picked} text={text} setText={setText} onClose={close} onSend={send} />
}

function ReplyBox({
  boxRef,
  scrollRef,
  picked,
  text,
  setText,
  onClose,
  onSend
}: {
  boxRef: RefObject<HTMLDivElement | null>
  scrollRef: RefObject<HTMLElement | null>
  picked: Picked
  text: string
  setText: (text: string) => void
  onClose: () => void
  onSend: (reply: string) => void
}) {
  const field = useRef<HTMLTextAreaElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  const textRef = useRef(text)
  textRef.current = text
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  const pendingCaret = useRef<number | null>(null)
  const dictation = useDictation({
    get: () => ({ text: textRef.current, caret: field.current?.selectionStart ?? textRef.current.length }),
    set: (value, caret) => {
      textRef.current = value
      pendingCaret.current = caret
      setText(value)
    }
  })
  const dictationRef = useRef(dictation)
  dictationRef.current = dictation
  const live = display(dictation.state)
  const shown = dictation.active ? live.before + live.interim + live.after : text

  // Über der Auswahl (sonst darunter), beim Scrollen mit; verlässt sie den Verlauf, schließt ein leeres Feld
  useLayoutEffect(() => {
    const el = boxRef.current
    const root = scrollRef.current
    if (!el || !root) return
    const place = () => {
      const rects = [...picked.range.getClientRects()].filter((r) => r.width > 0 && r.height > 0)
      // Nachricht neu gezeichnet oder aus der virtuellen Liste gefallen: Feld bleibt, wo es ist
      if (!rects.length) return
      const view = root.getBoundingClientRect()
      const first = rects[0]
      const last = rects[rects.length - 1]
      if ((last.bottom < view.top || first.top > view.bottom) && !textRef.current.trim() && !dictationRef.current.active) return closeRef.current()
      const h = el.offsetHeight
      const above = first.top - GAP - h
      const top = above >= view.top ? above : last.bottom + GAP
      setPos({
        left: Math.max(GAP, Math.min(first.left - 16, window.innerWidth - el.offsetWidth - GAP)),
        top: Math.max(view.top + GAP, Math.min(top, view.bottom - h - GAP))
      })
    }
    place()
    const ro = new ResizeObserver(place)
    ro.observe(el)
    ro.observe(root)
    root.addEventListener('scroll', place, { passive: true })
    window.addEventListener('resize', place)
    return () => {
      ro.disconnect()
      root.removeEventListener('scroll', place)
      window.removeEventListener('resize', place)
    }
  }, [picked, boxRef, scrollRef])

  // Die Auswahl des Browsers verschwindet, sobald das Feld den Fokus hat – die Stelle bleibt über eine eigene Hervorhebung sichtbar
  useEffect(() => {
    CSS.highlights.set(HIGHLIGHT, new Highlight(picked.range))
    return () => void CSS.highlights.delete(HIGHLIGHT)
  }, [picked])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        if (dictationRef.current.active) dictationRef.current.discard()
        else closeRef.current()
        return
      }
      // Ein Klick in den Verlauf fokussiert seinen Container (stickToBottom)
      const at = document.activeElement
      const nowhere = !at || at === document.body || at === scrollRef.current
      if (nowhere && e.key.length === 1 && e.key !== ' ' && !e.metaKey && !e.ctrlKey) field.current?.focus({ preventScroll: true })
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [scrollRef])

  useLayoutEffect(() => {
    const el = field.current
    if (!el) return
    el.style.height = '0px'
    el.style.height = `${Math.min(140, el.scrollHeight)}px`
    if (dictation.active || pendingCaret.current === null) return
    el.focus({ preventScroll: true })
    el.setSelectionRange(pendingCaret.current, pendingCaret.current)
    pendingCaret.current = null
  }, [shown, dictation.active])

  const submit = () => {
    const reply = dictation.takeNow().trim()
    if (reply) onSend(reply)
  }
  const btn = 'flex h-7 w-7 flex-none items-center justify-center rounded-lg'
  return createPortal(
    <div
      ref={boxRef}
      role="dialog"
      aria-label={t('Reply to selection')}
      data-popover-layer
      className="menu-pop fixed z-[60] flex animate-pop-in items-end gap-1 py-1.5 pr-1.5 pl-3.5 text-ink"
      style={{ width: WIDTH, left: pos?.left ?? -9999, top: pos?.top ?? -9999 }}
    >
      <textarea
        ref={field}
        rows={1}
        value={shown}
        readOnly={dictation.active}
        placeholder={dictation.active ? t('Speak now …') : t('Write a reply')}
        aria-label={t('Write a reply')}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
          e.preventDefault()
          submit()
        }}
        className="min-w-0 flex-1 resize-none bg-transparent py-[3px] text-[14px] leading-[1.55] outline-none placeholder:text-faint"
      />
      {!dictation.broken && (
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          aria-label={dictation.listening ? t('Stop dictation') : t('Dictate')}
          title={dictation.listening ? t('Stop dictation') : t('Dictate')}
          onClick={() => (dictation.listening ? dictation.stop() : dictation.start())}
          className={cx(btn, 'text-text2 hover:bg-hover hover:text-ink', dictation.listening && 'bg-accent-soft text-accent')}
        >
          <Mic size={15} />
        </button>
      )}
      {!!shown.trim() && (
        <button type="button" onMouseDown={(e) => e.preventDefault()} aria-label={t('Send')} title={t('Send (Enter)')} onClick={submit} className={cx(btn, 'bg-accent text-accent-fg hover:brightness-110')}>
          <ArrowUp size={15} strokeWidth={2.4} />
        </button>
      )}
    </div>,
    document.body
  )
}
