// Zeichen K1 und Wortmarke (PRODUCT_NAME). Das Zeichen läuft in currentColor; die Lücken am Über-/Unterlauf sind echt
// durchsichtig (Maske statt weißer Fläche), damit es auf jeder Fläche in Hell und Dunkel stimmt.
import { useId } from 'react'
import { MARK_HALO_WIDTH, MARK_INK_WIDTH, MARK_OVER_INK, MARK_PATHS, MARK_VIEWBOX, PRODUCT_NAME } from '@shared/brand'
import { cx } from '../lib/format'

export function BrandMark({ size = 20, className, title }: { size?: number; className?: string; title?: string }) {
  const id = useId().replace(/:/g, '')
  const [loop, ...over] = MARK_PATHS
  return (
    <svg width={size} height={size} viewBox={MARK_VIEWBOX} className={cx('flex-none', className)} role={title ? 'img' : undefined} aria-label={title} aria-hidden={title ? undefined : true}>
      <mask id={`k1-${id}`} maskUnits="userSpaceOnUse" x="0" y="0" width="120" height="120">
        <rect width="120" height="120" fill="#fff" />
        {over.map((d, i) => (
          <path key={i} d={d} fill="none" stroke="#000" strokeWidth={MARK_HALO_WIDTH} strokeLinecap="butt" strokeLinejoin="round" />
        ))}
      </mask>
      <path d={loop} fill="none" stroke="currentColor" strokeWidth={MARK_INK_WIDTH} strokeLinejoin="round" mask={`url(#k1-${id})`} />
      {MARK_OVER_INK.map((d, i) => (
        <path key={i} d={d} fill="none" stroke="currentColor" strokeWidth={MARK_INK_WIDTH} strokeLinecap="butt" strokeLinejoin="round" />
      ))}
    </svg>
  )
}

/** Wortmarke in Space Grotesk 600 (Laufweite −2,5 %), optional mit Zeichen links davon. */
export function BrandLockup({ size = 21, mark = true, className }: { size?: number; mark?: boolean; className?: string }) {
  return (
    <span className={cx('inline-flex items-center', className)} style={{ gap: Math.round(size * 0.34) }}>
      {mark && <BrandMark size={Math.round(size * 1.15)} />}
      <span className="font-brand font-semibold leading-none" style={{ fontSize: size, letterSpacing: '-0.025em' }}>
        {PRODUCT_NAME}
      </span>
    </span>
  )
}
