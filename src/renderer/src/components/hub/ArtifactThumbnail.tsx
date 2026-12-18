// Miniatur eines Artefakts – eine Komponente für Chat-Karte, Threads-Panel und Bibliothek.
// Das Bild rendert der Hauptprozess beim ersten Anzeigen (je Artefakt und Version zwischengespeichert). Solange es
// entsteht: ruhiger Platzhalter mit dem Symbol der Art; ohne Bild (Link, Rendern gescheitert): Symbol und Art.
import { useEffect, useRef, useState } from 'react'
import { File, FileCode2, FileText, Globe, Image as ImageIcon, Images, Presentation } from 'lucide-react'
import type { Artifact } from '@shared/types'
import { invoke } from '../../lib/api'
import { KIND_TINT } from '../../lib/artifacts'
import { cx } from '../../lib/format'

/** data-URL der Miniatur: undefined = lädt, null = keine. Erst, wenn das Element sichtbar wird. */
export function useArtifactThumbnail(id: string, version: number, changed = false): [React.RefObject<HTMLDivElement | null>, string | null | undefined] {
  const ref = useRef<HTMLDivElement>(null)
  const [seen, setSeen] = useState(false)
  const [src, setSrc] = useState<string | null | undefined>(undefined)
  useEffect(() => {
    const el = ref.current
    if (!el || seen) return
    if (typeof IntersectionObserver === 'undefined') return setSeen(true)
    const io = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && setSeen(true), { rootMargin: '200px' })
    io.observe(el)
    return () => io.disconnect()
  }, [seen])
  useEffect(() => {
    if (!seen) return
    let alive = true
    invoke('hub.artifacts.thumbnail', id, version, changed)
      .then((d) => alive && setSrc(d))
      .catch(() => alive && setSrc(null))
    return () => {
      alive = false
    }
  }, [seen, id, version, changed])
  return [ref, src]
}

export function ArtifactThumbnail({
  id,
  version,
  kind,
  design,
  slides,
  label,
  className,
  changed
}: {
  id: string
  version: number
  kind: Artifact['kind']
  /** Design mit Boards (eigenes Symbol) */
  design?: boolean
  slides?: boolean
  /** Text unter dem Symbol, wenn es kein Bild gibt (z. B. Art oder Dateiendung) */
  label?: string
  className?: string
  /** Design: das in dieser Version geänderte Board zeigen (Versionsliste) */
  changed?: boolean
}) {
  const [ref, src] = useArtifactThumbnail(id, version, changed)
  const t = KIND_TINT[kind]
  const Icon = design ? (slides ? Presentation : Images) : kind === 'link' ? Globe : kind === 'image' ? ImageIcon : kind === 'markdown' ? FileText : kind === 'html' ? FileCode2 : File
  return (
    <div ref={ref} className={cx('relative overflow-hidden bg-surface', className)}>
      {src ? (
        <img src={src} alt="" draggable={false} className="h-full w-full object-cover object-top" />
      ) : (
        <div className={cx('flex h-full w-full flex-col items-center justify-center gap-1.5', src === undefined && 'animate-pulse')} style={{ background: t.tint, color: t.ink }}>
          <Icon size={22} strokeWidth={1.6} />
          {src === null && label && <span className="max-w-[90%] truncate text-[11px] font-semibold tracking-wide">{label}</span>}
        </div>
      )}
      {/* feine Kante: helle Miniaturen heben sich im dunklen Modus ab */}
      <span aria-hidden className="pointer-events-none absolute inset-0 rounded-[inherit] shadow-[inset_0_0_0_1px_var(--c-line)]" />
    </div>
  )
}
