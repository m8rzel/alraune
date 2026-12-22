// Stick to the bottom like claude.ai: as long as the user is at the bottom, the history follows new content. Any movement
// upward (wheel/trackpad, keys, dragging the scrollbar, touch) turns following off IMMEDIATELY – not only past a
// threshold, otherwise every new piece of text pulls the list back while scrolling up (flicker). It only turns back on
// at the very bottom or via "Jump to end".
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'

/** Distance to the end from which "bottom" applies (rounding, subpixels). */
export const BOTTOM_SLACK = 4
const SCROLL_STYLE = { overflowAnchor: 'none' } as const
const UP_KEYS = new Set(['ArrowUp', 'PageUp', 'Home'])

export function isAtBottom(el: HTMLElement, slack = BOTTOM_SLACK): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight <= slack
}

/**
 * Manages stick (ref for VirtualList & effects) and showJump (button "Jump to end") for a scroll container.
 * Attach onScroll to the container; jumpToEnd for the button and when sending.
 */
export function useStickToBottom(scrollRef: RefObject<HTMLElement | null>, resetKey?: unknown) {
  const stick = useRef(true)
  const [showJump, setShowJump] = useState(false)
  const lastTop = useRef(0)

  const release = useCallback((el: HTMLElement) => {
    // Already at the very top (or everything fits in the window): nothing to release, otherwise following would turn off for no reason
    if (!stick.current || el.scrollTop <= 0) return
    stick.current = false
    // From here on only a real movement down counts; the delayed scroll event of the last catch-up doesn't
    lastTop.current = el.scrollTop
    setShowJump(true)
  }, [])

  // As React props on the container (not via addEventListener on mount): the container often only appears after
  // loading, a one-time effect wouldn't find it then
  const dragging = useRef(false)
  const onWheel = useCallback((e: React.WheelEvent<HTMLElement>) => {
    if (e.deltaY < 0) release(e.currentTarget)
    // Already at the end: scrolling further no longer fires a scroll event, but should follow again
    else if (e.deltaY > 0 && !stick.current && isAtBottom(e.currentTarget)) {
      stick.current = true
      setShowJump(false)
    }
  }, [release])
  const onKeyDown = useCallback((e: React.KeyboardEvent<HTMLElement>) => {
    if (UP_KEYS.has(e.key) || (e.key === ' ' && e.shiftKey)) release(e.currentTarget)
  }, [release])
  // Scrollbar or touch: pointer directly on the container (not on an entry) → the movement decides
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

  // New thread / different tab: start at the bottom again
  useEffect(() => {
    stick.current = true
    setShowJump(false)
  }, [resetKey])

  const onScroll = useCallback((e: React.UIEvent<HTMLElement>) => {
    const el = e.currentTarget
    const before = lastTop.current
    if (dragging.current && el.scrollTop < before) release(el)
    lastTop.current = el.scrollTop
    // Only re-stick going down: slow scrolling up (1–3 px per event) stays within BOTTOM_SLACK and
    // would otherwise be pulled back immediately
    if (isAtBottom(el) && el.scrollTop > before) stick.current = true
    setShowJump(!stick.current)
  }, [release])

  const jumpToEnd = useCallback(() => {
    stick.current = true
    setShowJump(false)
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [scrollRef])

  /** Attach to the scroll container: {...scrollProps} */
  // tabIndex -1: a click into the history focuses the container so that PageUp/ArrowUp arrive here (without a tab stop)
  // overflow-anchor off: VirtualList compensates height changes itself; the browser would do it a second time
  const scrollProps = { onScroll, onWheel, onKeyDown, onPointerDown, tabIndex: -1, style: SCROLL_STYLE }
  return { stick, showJump, scrollProps, jumpToEnd }
}
