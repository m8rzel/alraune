// Am Ende kleben wie bei claude.ai: Solange der Nutzer unten ist, folgt der Verlauf neuen Inhalten. Jede Bewegung
// nach oben (Rad/Trackpad, Tasten, Scrollbalken ziehen, Touch) schaltet das Folgen SOFORT ab – nicht erst ab einer
// Schwelle, sonst zieht jedes neue Stück Text die Liste zurück, während man hochscrollt (Flackern). Wieder an geht es
// erst ganz unten oder über „Zum Ende“.
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'

/** Abstand zum Ende, ab dem „unten“ gilt (Rundung, Subpixel). */
export const BOTTOM_SLACK = 4
const UP_KEYS = new Set(['ArrowUp', 'PageUp', 'Home'])

export function isAtBottom(el: HTMLElement, slack = BOTTOM_SLACK): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight <= slack
}

/**
 * Verwaltet stick (Ref für VirtualList & Effekte) und showJump (Knopf „Zum Ende“) für einen Scroll-Container.
 * onScroll an den Container hängen; jumpToEnd für den Knopf und beim Absenden.
 */
export function useStickToBottom(scrollRef: RefObject<HTMLElement | null>, resetKey?: unknown) {
  const stick = useRef(true)
  const [showJump, setShowJump] = useState(false)
  const lastTop = useRef(0)

  const release = useCallback(() => {
    if (!stick.current) return
    stick.current = false
    setShowJump(true)
  }, [])

  // Als React-Props am Container (nicht per addEventListener beim Einhängen): der Container erscheint oft erst nach
  // dem Laden, ein einmaliger Effekt fände ihn dann nicht
  const dragging = useRef(false)
  const onWheel = useCallback((e: React.WheelEvent<HTMLElement>) => {
    if (e.deltaY < 0) release()
  }, [release])
  const onKeyDown = useCallback((e: React.KeyboardEvent<HTMLElement>) => {
    if (UP_KEYS.has(e.key) || (e.key === ' ' && e.shiftKey)) release()
  }, [release])
  // Scrollbalken oder Touch: Zeiger direkt auf dem Container (nicht auf einem Eintrag) → die Bewegung entscheidet
  const onPointerDown = useCallback((e: React.PointerEvent<HTMLElement>) => {
    if (e.target === e.currentTarget || e.pointerType === 'touch') {
      dragging.current = true
      const end = () => {
        dragging.current = false
        window.removeEventListener('pointerup', end)
        window.removeEventListener('pointercancel', end)
      }
      window.addEventListener('pointerup', end)
      window.addEventListener('pointercancel', end)
    }
  }, [])

  // Neuer Thread / anderer Reiter: wieder unten anfangen
  useEffect(() => {
    stick.current = true
    setShowJump(false)
  }, [resetKey])

  const onScroll = useCallback((e: React.UIEvent<HTMLElement>) => {
    const el = e.currentTarget
    if (dragging.current && el.scrollTop < lastTop.current) release()
    lastTop.current = el.scrollTop
    if (isAtBottom(el)) {
      if (!stick.current) stick.current = true
      setShowJump(false)
    } else if (!stick.current) setShowJump(true)
  }, [release])

  const jumpToEnd = useCallback(() => {
    stick.current = true
    setShowJump(false)
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [scrollRef])

  /** An den Scroll-Container hängen: {...scrollProps} */
  // tabIndex -1: Klick in den Verlauf fokussiert den Container, damit Bild↑/Pfeil↑ hier ankommen (ohne Tab-Stopp)
  const scrollProps = { onScroll, onWheel, onKeyDown, onPointerDown, tabIndex: -1 }
  return { stick, showJump, scrollProps, jumpToEnd }
}
