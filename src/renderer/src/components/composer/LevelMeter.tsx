// Pegelanzeige beim Diktat: Punkte für Stille, Striche für Lautstärke; neueste Werte rechts, läuft nach links durch.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { SILENCE } from '../../lib/dictation'
import { cx } from '../../lib/format'

/** Breite eines Werts samt Abstand (2 px Strich + 2 px Lücke). */
const STEP = 4
const MAX_H = 20

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false)
  useEffect(() => {
    const m = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    if (!m) return
    const on = () => setReduced(m.matches)
    m.addEventListener('change', on)
    return () => m.removeEventListener('change', on)
  }, [])
  return reduced
}

/** Pegelwerte von außen (0…1, neueste am Ende); die Anzeige abonniert sie selbst. */
export interface LevelSource {
  get: () => number[]
  subscribe: (fn: () => void) => () => void
}
const noSubscribe = () => () => undefined

export function LevelMeter({ source, className }: { source: LevelSource; className?: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const [count, setCount] = useState(48)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = () => setCount(Math.max(8, Math.floor(el.clientWidth / STEP)))
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  // Weniger Bewegung gewünscht: Anzeige nur zweimal je Sekunde erneuern statt bei jedem Wert
  const reduced = useReducedMotion()
  const live = useSyncExternalStore(reduced ? noSubscribe : source.subscribe, source.get)
  const [held, setHeld] = useState(source.get)
  useEffect(() => {
    if (!reduced) return
    setHeld(source.get())
    const t = setInterval(() => setHeld(source.get()), 500)
    return () => clearInterval(t)
  }, [reduced, source])
  const values = reduced ? held : live
  const shown = values.slice(-count)
  const pad = count - shown.length
  const dot = 'h-[2px] w-[2px] flex-none rounded-full bg-faint'
  return (
    <div ref={ref} aria-hidden data-testid="level-meter" className={cx('flex items-center justify-end gap-[2px] overflow-hidden', className)} style={{ height: MAX_H }}>
      {Array.from({ length: pad }, (_, i) => (
        <span key={'p' + i} className={dot} />
      ))}
      {shown.map((v, i) =>
        v < SILENCE ? (
          <span key={i} className={dot} />
        ) : (
          <span key={i} className="w-[2px] flex-none rounded-full bg-text2" style={{ height: Math.round(3 + v * (MAX_H - 3)) }} />
        )
      )}
    </div>
  )
}
