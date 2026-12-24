// Thumbnail of an artifact – one component for chat card, threads panel and library.
// The main process renders the image on first display (cached per artifact and version). While it is
// being created: calm placeholder with the kind's icon; without an image (link, rendering failed): icon and kind.
import { useEffect, useRef, useState } from 'react'
import { Box, File, FileCode2, FileText, Globe, Image as ImageIcon, Images, Presentation } from 'lucide-react'
import type { Artifact } from '@shared/types'
import { invoke } from '../../lib/api'
import { KIND_TINT } from '../../lib/artifacts'
import { cx } from '../../lib/format'

/** data URL of the thumbnail: undefined = loading, null = none. Only once the element becomes visible. */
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
  model,
  label,
  className,
  changed
}: {
  id: string
  version: number
  kind: Artifact['kind']
  /** Design with boards (own icon) */
  design?: boolean
  slides?: boolean
  /** 3D model (own icon) */
  model?: boolean
  /** Text below the icon when there is no image (e.g. kind or file extension) */
  label?: string
  className?: string
  /** Design: show the board changed in this version (version list) */
  changed?: boolean
}) {
  const [ref, src] = useArtifactThumbnail(id, version, changed)
  const t = KIND_TINT[kind]
  const Icon = model ? Box : design ? (slides ? Presentation : Images) : kind === 'link' ? Globe : kind === 'image' ? ImageIcon : kind === 'markdown' ? FileText : kind === 'html' ? FileCode2 : File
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
      {/* fine edge: light thumbnails stand out in dark mode */}
      <span aria-hidden className="pointer-events-none absolute inset-0 rounded-[inherit] shadow-[inset_0_0_0_1px_var(--c-line)]" />
    </div>
  )
}
