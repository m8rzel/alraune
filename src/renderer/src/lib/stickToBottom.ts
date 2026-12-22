// Am Ende kleben wie bei claude.ai: Solange der Nutzer unten ist, folgt der Verlauf neuen Inhalten. Jede Bewegung
// nach oben (Rad/Trackpad, Tasten, Scrollbalken ziehen, Touch) schaltet das Folgen SOFORT ab – nicht erst ab einer
// Schwelle, sonst zieht jedes neue Stück Text die Liste zurück, während man hochscrollt (Flackern). Wieder an geht es
// erst ganz unten oder über „Zum Ende“.
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'

/** Abstand zum Ende, ab dem „unten“ gilt (Rundung, Subpixel). */
export const BOTTOM_SLACK = 4
const SCROLL_STYLE = { overflowAnchor: 'none' } as const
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

  const release = useCallback((el: HTMLElement) => {
    // Schon ganz oben (oder alles passt ins Fenster): nichts zu lösen, sonst ginge das Folgen grundlos aus
    if (!stick.current || el.scrollTop <= 0) return
    stick.current = false
    // Ab hier zählt nur eine echte Bewegung nach unten; das verspätete Scroll-Ereignis des letzten Nachziehens nicht
    lastTop.current = el.scrollTop
    setShowJump(true)
  }, [])

  // Als React-Props am Container (nicht per addEventListener beim Einhängen): der Container erscheint oft erst nach
  // dem Laden, ein einmaliger Effekt fände ihn dann nicht
  const dragging = useRef(false)
  const onWheel = useCallback((e: React.WheelEvent<HTMLElement>) => {
    if (e.deltaY < 0) release(e.currentTarget)
    // Schon am Ende: Weiterscrollen löst kein Scroll-Ereignis mehr aus, soll aber wieder folgen
    else if (e.deltaY > 0 && !stick.current && isAtBottom(e.currentTarget)) {
      stick.current = true
      setShowJump(false)
    }
  }, [release])
  const onKeyDown = useCallback((e: React.KeyboardEvent<HTMLElement>) => {
    if (UP_KEYS.has(e.key) || (e.key === ' ' && e.shiftKey)) release(e.currentTarget)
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
    const before = lastTop.current
    if (dragging.current && el.scrollTop < before) release(el)
    lastTop.current = el.scrollTop
    // Nur nach unten wieder ankleben: Langsames Hochscrollen (1–3 px je Ereignis) bleibt innerhalb von BOTTOM_SLACK und
    // würde sonst sofort zurückgezogen
    if (isAtBottom(el) && el.scrollTop > before) stick.current = true
    setShowJump(!stick.current)
  }, [release])

  const jumpToEnd = useCallback(() => {
    stick.current = true
    setShowJump(false)
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [scrollRef])

  /** An den Scroll-Container hängen: {...scrollProps} */
  // tabIndex -1: Klick in den Verlauf fokussiert den Container, damit Bild↑/Pfeil↑ hier ankommen (ohne Tab-Stopp)
  // overflow-anchor aus: VirtualList gleicht Höhenänderungen selbst aus; der Browser täte es ein zweites Mal
  const scrollProps = { onScroll, onWheel, onKeyDown, onPointerDown, tabIndex: -1, style: SCROLL_STYLE }
  return { stick, showJump, scrollProps, jumpToEnd }
}
