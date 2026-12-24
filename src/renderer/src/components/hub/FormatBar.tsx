// Small bar at the selected element of a board or page: bold, italic, link, size, color, alignment, replace image.
// It lives in the UI (not in the board) so it keeps its size at every zoom, and follows the element every frame.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { AArrowDown, AArrowUp, AlignCenter, AlignLeft, AlignRight, Bold, Copy, ImageUp, Italic, Link2, MessagesSquare, Trash2, Unlink } from 'lucide-react'
import { MenuButton } from '../Menu'
import { toast } from '../../lib/toast'
import { friendlyError } from '../../lib/api'
import { t } from '@shared/i18n'

/** Element in the board's window */
export type ElementRect = { x: number; y: number; w: number; h: number }
/** Caret while typing: marked words, what they look like, address of the link around them (null: none) */
export type Caret = { range: boolean; plain: boolean; bold: boolean; italic: boolean; href: string | null }

/** Longest side of an inserted picture; larger ones are scaled down so the page stays light */
const MAX_SIDE = 2000
/** A board may have 2 MB in total, so several pictures should fit */
const MAX_IMAGE_CHARS = 450_000

const readDataUrl = (f: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result))
    r.onerror = () => reject(new Error(t('The image could not be read')))
    r.readAsDataURL(f)
  })

/** Picture as a data: address (the page needs no further file, also in shared links); scaled down if it is too large. */
async function imageAddress(file: File): Promise<string> {
  if (/svg|gif/.test(file.type) && file.size < MAX_IMAGE_CHARS * 0.7) return readDataUrl(file)
  const bmp = await createImageBitmap(file).catch(() => {
    throw new Error(t('The image could not be read'))
  })
  const side = Math.max(bmp.width, bmp.height)
  if (side <= MAX_SIDE && file.size < 300_000) return readDataUrl(file)
  for (const [max, quality] of [[MAX_SIDE, 0.86], [1600, 0.8], [1200, 0.75], [800, 0.7], [600, 0.6]] as const) {
    const k = Math.min(1, max / side)
    const c = document.createElement('canvas')
    c.width = Math.max(1, Math.round(bmp.width * k))
    c.height = Math.max(1, Math.round(bmp.height * k))
    c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height)
    const url = c.toDataURL('image/webp', quality)
    if (url.length < MAX_IMAGE_CHARS) return url
  }
  throw new Error(t('The image is too large'))
}

const btn = (on = false) => `flex h-7 min-w-7 items-center justify-center rounded-md px-1 ${on ? 'bg-active text-ink' : 'text-text2 hover:bg-hover hover:text-ink'}`
function Btn({ label, on, onClick, children }: { label: string; on?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-label={label} aria-pressed={on} data-tip={label} className={btn(on)} onClick={onClick}>
      {children}
    </button>
  )
}

export function FormatBar({
  info,
  typing,
  caret,
  frame,
  rect,
  scale,
  color,
  swatches,
  onStyle,
  onFormat,
  onHref,
  onSrc,
  onAction,
  onAskChat
}: {
  info: { id: string; tag: string; textual: boolean; src: string | null; href: string | null; styles: Record<string, string> }
  typing: boolean
  caret: Caret | null
  frame: RefObject<HTMLIFrameElement | null>
  rect: RefObject<ElementRect | null>
  /** Zoom of the board on screen */
  scale: () => number
  color: string
  swatches: string[]
  onStyle: (s: Record<string, string>) => void
  onFormat: (what: 'bold' | 'italic' | 'link', value?: string) => void
  onHref: (v: string) => void
  onSrc: (v: string) => void
  onAction: (cmd: 'duplicate' | 'delete') => void
  onAskChat: () => void
}) {
  const bar = useRef<HTMLDivElement>(null)
  const file = useRef<HTMLInputElement>(null)
  /** Address field open: with this content */
  const [link, setLink] = useState<string | null>(null)
  useEffect(() => setLink(null), [info.id])

  // The board moves with zoom and scroll without telling us: follow it on every frame
  useLayoutEffect(() => {
    let raf = 0
    const place = () => {
      raf = requestAnimationFrame(place)
      const el = bar.current
      const f = frame.current?.getBoundingClientRect()
      const r = rect.current
      if (!el) return
      if (!f || !r) {
        el.style.visibility = 'hidden'
        return
      }
      const k = scale()
      const top = f.top + r.y * k
      const bottom = top + r.h * k
      const seen = { top: Math.max(f.top, 0), bottom: Math.min(f.bottom, innerHeight), left: Math.max(f.left, 0), right: Math.min(f.right, innerWidth) }
      if (bottom < seen.top || top > seen.bottom) {
        el.style.visibility = 'hidden'
        return
      }
      const gap = 10
      let y = top - el.offsetHeight - gap
      if (y < seen.top + 4) y = bottom + gap
      if (y + el.offsetHeight > seen.bottom - 4) y = seen.top + 8 // taller than the window: at the top edge
      const x = Math.max(8, Math.min(Math.max(seen.left + 4, f.left + r.x * k), Math.min(seen.right, innerWidth) - el.offsetWidth - 8))
      el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`
      el.style.visibility = 'visible'
    }
    place()
    return () => cancelAnimationFrame(raf)
  }, [frame, rect, scale])

  const s = info.styles
  const plain = !!caret?.plain
  const words = typing && !!caret && !plain
  const bold = words ? caret.bold : Number(s.fontWeight) >= 600
  const italic = words ? caret.italic : s.fontStyle === 'italic'
  const href = words && caret.href !== null ? caret.href : info.href
  const size = Math.round(parseFloat(s.fontSize ?? '') || 16)
  const line = <div className="mx-0.5 h-4 w-px flex-none bg-line-soft" />
  const applyLink = (v: string) => {
    let to = v.trim()
    // "example.com" means the website, "checkout.html" the board of that name
    if (/^[\w-]+(\.[\w-]+)+([/?#].*)?$/.test(to) && !/^[\w-]+\.html([?#].*)?$/.test(to)) to = `https://${to}`
    setLink(null)
    if (words) onFormat('link', to)
    else if (info.href !== null) onHref(to)
  }

  return createPortal(
    <div
      ref={bar}
      role="toolbar"
      aria-label={t('Format')}
      className="fixed top-0 left-0 z-40 flex items-center gap-0.5 rounded-lg border border-line2 bg-pop p-1 text-[12.5px] text-ink shadow-[0_4px_16px_rgba(0,0,0,0.16)]"
      style={{ visibility: 'hidden' }}
      // Keep the caret in the page
      onMouseDown={(e) => !(e.target instanceof HTMLInputElement) && e.preventDefault()}
    >
      {link !== null ? (
        <form
          className="flex items-center gap-1"
          onSubmit={(e) => {
            e.preventDefault()
            applyLink(link)
          }}
        >
          <input
            autoFocus
            aria-label={t('Link address')}
            placeholder="https://…"
            value={link}
            onChange={(e) => setLink(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Escape') return
              e.preventDefault()
              e.stopPropagation()
              setLink(null)
            }}
            className="h-7 w-[240px] rounded-md border border-line2 bg-surface px-2 text-[12.5px] text-ink outline-none focus:border-line3"
          />
          <button type="submit" className={`${btn()} px-2`}>
            {t('Apply')}
          </button>
          {href && (
            <Btn label={t('Remove link')} onClick={() => applyLink('')}>
              <Unlink size={14} />
            </Btn>
          )}
        </form>
      ) : (
        <>
          {info.textual && !plain && (
            <>
              <Btn label={t('Bold (⌘B)')} on={bold} onClick={() => (words ? onFormat('bold') : onStyle({ fontWeight: bold ? '400' : '700' }))}>
                <Bold size={14} />
              </Btn>
              <Btn label={t('Italic (⌘I)')} on={italic} onClick={() => (words ? onFormat('italic') : onStyle({ fontStyle: italic ? 'normal' : 'italic' }))}>
                <Italic size={14} />
              </Btn>
              {(words || info.href !== null) && (
                <Btn label={t('Link')} on={!!href} onClick={() => setLink(href ?? '')}>
                  <Link2 size={14} />
                </Btn>
              )}
              {line}
              <Btn label={t('Smaller text')} onClick={() => onStyle({ fontSize: `${Math.max(6, size - (size > 32 ? 4 : 1))}px` })}>
                <AArrowDown size={15} />
              </Btn>
              <span className="min-w-5 text-center text-[11.5px] text-muted tabular-nums">{size}</span>
              <Btn label={t('Larger text')} onClick={() => onStyle({ fontSize: `${Math.min(400, size + (size >= 32 ? 4 : 1))}px` })}>
                <AArrowUp size={15} />
              </Btn>
              <MenuButton
                label={t('Text color')}
                width={196}
                className={btn()}
                items={[
                  {
                    kind: 'custom',
                    id: 'colors',
                    render: (close) => (
                      <div className="grid grid-cols-6 gap-1.5 p-2">
                        {swatches.map((c) => (
                          <button
                            key={c}
                            type="button"
                            aria-label={c}
                            className="h-6 w-6 rounded border border-line2"
                            style={{ background: c }}
                            onClick={() => {
                              onStyle({ color: c })
                              close()
                            }}
                          />
                        ))}
                      </div>
                    )
                  }
                ]}
              >
                <span className="block h-4 w-4 rounded-full border border-line2" style={{ background: color || 'transparent' }} />
              </MenuButton>
              <MenuButton
                label={t('Text alignment')}
                width={160}
                className={btn()}
                items={[
                  { id: 'left', label: t('Left'), icon: <AlignLeft size={14} />, onSelect: () => onStyle({ textAlign: 'left' }) },
                  { id: 'center', label: t('Center'), icon: <AlignCenter size={14} />, onSelect: () => onStyle({ textAlign: 'center' }) },
                  { id: 'right', label: t('Right'), icon: <AlignRight size={14} />, onSelect: () => onStyle({ textAlign: 'right' }) }
                ]}
              >
                {s.textAlign === 'center' ? <AlignCenter size={14} /> : s.textAlign === 'right' || s.textAlign === 'end' ? <AlignRight size={14} /> : <AlignLeft size={14} />}
              </MenuButton>
              {line}
            </>
          )}
          {info.src !== null && (
            <>
              <button type="button" className={`${btn()} gap-1.5 px-2`} onClick={() => file.current?.click()}>
                <ImageUp size={14} /> {t('Replace image')}
              </button>
              <input
                ref={file}
                type="file"
                accept="image/*"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  e.target.value = ''
                  if (f) void imageAddress(f).then(onSrc, (err) => toast.error(friendlyError(err)))
                }}
              />
              {line}
            </>
          )}
          <Btn label={t('Discuss in chat')} onClick={onAskChat}>
            <MessagesSquare size={14} />
          </Btn>
          {!typing && (
            <>
              <Btn label={t('Duplicate')} onClick={() => onAction('duplicate')}>
                <Copy size={14} />
              </Btn>
              <Btn label={t('Delete')} onClick={() => onAction('delete')}>
                <Trash2 size={14} />
              </Btn>
            </>
          )}
        </>
      )}
    </div>,
    document.body
  )
}
