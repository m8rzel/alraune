// Anhang-Kacheln wie bei claude.ai: im Eingabefeld (mit Entfernen) und an gesendeten Nachrichten (Klick = Vorschau).
import { BookText, ExternalLink, FileText, FolderOpen, MoreHorizontal, X } from 'lucide-react'
import { getLocale, localeTag, t, tn } from '@shared/i18n'
import { useEffect, useState } from 'react'
import type { AttachmentInfo, AttachmentPreview } from '@shared/api/ui'
import { fileName, type MessageAttachment } from '@shared/attachments'
import { invoke, useApi } from '../lib/api'
import { useOpenContent } from '../lib/contentTabs'
import { cx } from '../lib/format'
import type { SelectionAnswer } from '../lib/quote'
import { toast } from '../lib/toast'
import { Markdown } from './Markdown'
import { MenuButton } from './Menu'
import { Modal, Spinner } from './ui'

export function formatBytes(n: number | null | undefined): string {
  if (n == null) return ''
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`
  const mb = (n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)
  return `${getLocale() === 'de' ? mb.replace('.', ',') : mb} MB`
}

const EXT_LABEL = (name: string) => {
  const m = /\.([a-z0-9]{1,5})$/i.exec(name)
  return m ? m[1].toUpperCase() : t('FILE')
}

/** Kleines Vorschaubild eines Bild-Anhangs (data-URL vom Hauptprozess). */
function Thumb({ path, className }: { path: string; className?: string }) {
  const [src, setSrc] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    invoke('attachments.preview', path)
      .then((p) => live && p?.type === 'image' && setSrc(p.dataUrl))
      .catch(() => {})
    return () => {
      live = false
    }
  }, [path])
  return src ? <img src={src} alt="" className={cx('object-cover', className)} /> : <div className={cx('bg-hover', className)} />
}

function subline(a: MessageAttachment, info: AttachmentInfo | undefined): string {
  if (a.kind === 'doc') return t('Context · {count} characters', { count: a.content.length.toLocaleString(localeTag()) })
  if (info && !info.exists) return t('No longer available')
  const parts = [EXT_LABEL(a.name ?? a.path)]
  if (info?.pages) parts.push(tn(info.pages, '{count} page', '{count} pages'))
  else if (info?.size != null) parts.push(formatBytes(info.size))
  return parts.join(' · ')
}

/** Eine Kachel. onRemove = im Eingabefeld; ohne = an einer Nachricht (Klick öffnet die Vorschau). */
export function AttachmentTile({ a, info, onRemove, onOpen }: { a: MessageAttachment; info?: AttachmentInfo; onRemove?: () => void; onOpen?: () => void }) {
  const name = a.kind === 'doc' ? a.label : (a.name ?? fileName(a.path))
  const missing = a.kind !== 'doc' && info && !info.exists
  if (a.kind === 'image' && !missing)
    return (
      <div className="group relative h-[64px] w-[64px] flex-none">
        <button type="button" onClick={onOpen} title={name} aria-label={t('View image {name}', { name })} className="block h-full w-full overflow-hidden rounded-[10px] border border-line">
          <Thumb path={a.path} className="h-full w-full" />
        </button>
        {onRemove && <RemoveButton name={name} onRemove={onRemove} />}
      </div>
    )
  return (
    <div className="group relative flex-none">
      <button
        type="button"
        onClick={onOpen}
        title={name}
        disabled={missing && !onRemove}
        className={cx('flex h-[64px] w-[200px] items-center gap-2.5 rounded-[10px] border border-line bg-surface px-2.5 text-left', !missing && 'hover:border-line3', missing && 'opacity-60')}
      >
        <span className="flex h-9 w-9 flex-none items-center justify-center rounded-lg bg-hover text-muted">{a.kind === 'doc' ? <BookText size={16} /> : <FileText size={16} />}</span>
        <span className="min-w-0">
          <span className="block truncate text-[13px] font-medium text-ink">{name}</span>
          <span className="block truncate text-[11.5px] text-muted">{subline(a, info)}</span>
        </span>
      </button>
      {onRemove && <RemoveButton name={name} onRemove={onRemove} />}
    </div>
  )
}

/** Karte einer hinzugefügten Antwort im Eingabefeld; die markierte Stelle steht im Hinweis. */
export function ReplyTile({ answer, onRemove }: { answer: SelectionAnswer; onRemove: () => void }) {
  return (
    <div className="group relative flex-none" title={answer.selected.trim().slice(0, 300)}>
      <div className="flex h-[64px] max-w-[240px] min-w-[64px] flex-col justify-center rounded-[10px] bg-hover px-3">
        <span className="truncate text-[13.5px] text-ink">{answer.reply}</span>
        <span className="text-[11.5px] text-muted">{t('Reply', undefined, 'card')}</span>
      </div>
      <RemoveButton name={answer.reply} onRemove={onRemove} />
    </div>
  )
}

function RemoveButton({ name, onRemove }: { name: string; onRemove: () => void }) {
  return (
    <button
      type="button"
      aria-label={t('Remove {name}', { name })}
      onClick={onRemove}
      className="absolute -top-1.5 -right-1.5 flex h-5 w-5 items-center justify-center rounded-full border border-line2 bg-surface text-muted opacity-0 shadow-sm group-focus-within:opacity-100 group-hover:opacity-100 hover:text-ink"
    >
      <X size={11} />
    </button>
  )
}

function useAttachmentPreview(a: MessageAttachment) {
  const [p, setP] = useState<AttachmentPreview | null | undefined>(a.kind === 'doc' ? { type: 'text', text: a.content, truncated: false } : undefined)
  useEffect(() => {
    if (a.kind === 'doc') return
    invoke('attachments.preview', a.path)
      .then(setP)
      .catch(() => setP(null))
  }, [a])
  const name = a.kind === 'doc' ? a.label : (a.name ?? fileName(a.path))
  const open = async () => {
    if (a.kind === 'doc') return
    if (!(await invoke('attachments.open', a.path).catch(() => false))) toast.error(t('This file can’t be opened directly – showing it in Finder works.'))
  }
  const reveal = async () => {
    if (a.kind === 'doc') return
    if (!(await invoke('attachments.reveal', a.path).catch(() => false))) toast.error(t('File no longer exists'))
  }
  return { p, name, open, reveal }
}

/** Inhalt eines Anhangs für das Inhalts-Panel: füllt die Fläche, PDF/Bild/Text wie in der Vorschau. */
export function AttachmentContent({ a }: { a: MessageAttachment }) {
  const { p, name, open, reveal } = useAttachmentPreview(a)
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {a.kind !== 'doc' && (
        <div className="flex h-9 flex-none items-center gap-1 border-b border-line-soft px-3">
          <button type="button" onClick={reveal} className="flex h-7 items-center gap-1.5 rounded-md px-2 text-[12.5px] text-muted hover:bg-hover hover:text-ink">
            <FolderOpen size={13} /> {t('Show in Finder')}
          </button>
          <button type="button" onClick={open} className="flex h-7 items-center gap-1.5 rounded-md px-2 text-[12.5px] text-muted hover:bg-hover hover:text-ink">
            <ExternalLink size={13} /> {t('Open')}
          </button>
        </div>
      )}
      {p === undefined ? (
        <div className="m-auto">
          <Spinner />
        </div>
      ) : p?.type === 'pdf' ? (
        <iframe src={p.url} title={name} className="min-h-0 w-full flex-1 border-0 bg-white" />
      ) : p?.type === 'image' ? (
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-6">
          <img src={p.dataUrl} alt={name} className="max-h-full max-w-full rounded-lg object-contain" />
        </div>
      ) : p?.type === 'text' ? (
        <div className="min-h-0 flex-1 overflow-auto px-8 py-6">
          {/\.md$/i.test(name) || a.kind === 'doc' ? (
            <Markdown text={p.text} className="mx-auto max-w-[760px]" />
          ) : (
            <pre className="text-[12.5px] leading-[1.55] break-words whitespace-pre-wrap text-text2">{p.text}</pre>
          )}
          {p.truncated && <div className="mt-2 text-xs text-faint">{t('Shortened – use “Open” for the whole file.')}</div>}
        </div>
      ) : (
        <div className="m-auto text-center text-[13px] text-muted">{t('No preview for this type. “Open” launches the right app.')}</div>
      )}
    </div>
  )
}

/** Vorschau eines Anhangs: Bild groß, Text/Markdown lesbar, sonst Öffnen und Finder. */
function PreviewDialog({ a, onClose }: { a: MessageAttachment; onClose: () => void }) {
  const { p, name, open, reveal } = useAttachmentPreview(a)
  return (
    <Modal
      title={<span className="truncate">{name}</span>}
      onClose={onClose}
      width={p?.type === 'image' || p?.type === 'pdf' ? 880 : 760}
      footer={
        a.kind !== 'doc' ? (
          <div className="flex gap-2">
            <button type="button" onClick={reveal} className="flex items-center gap-1.5 rounded-lg border border-line px-3 py-1.5 text-[13px] hover:bg-hover">
              <FolderOpen size={14} /> {t('Show in Finder')}
            </button>
            <button type="button" onClick={open} className="flex items-center gap-1.5 rounded-lg border border-line px-3 py-1.5 text-[13px] hover:bg-hover">
              <ExternalLink size={14} /> {t('Open')}
            </button>
          </div>
        ) : undefined
      }
    >
      <div className="max-h-[70vh] overflow-auto">
        {p === undefined ? (
          <div className="flex justify-center py-10">
            <Spinner />
          </div>
        ) : p?.type === 'pdf' ? (
          // Chromiums PDF-Betrachter (Seiten, Zoom, Suche); Quelle liefert nur bekannte Anhänge
          <iframe src={p.url} title={name} className="h-[58vh] w-full rounded-lg border border-line bg-white" />
        ) : p?.type === 'image' ? (
          <img src={p.dataUrl} alt={name} className="mx-auto max-h-[68vh] max-w-full rounded-lg object-contain" />
        ) : p?.type === 'text' ? (
          /\.md$/i.test(name) || a.kind === 'doc' ? (
            <Markdown text={p.text} className="md-sm" />
          ) : (
            <pre className="text-[12.5px] leading-[1.55] break-words whitespace-pre-wrap text-text2">{p.text}</pre>
          )
        ) : (
          <div className="py-8 text-center text-[13px] text-muted">{t('No preview for this type. “Open” launches the right app.')}</div>
        )}
        {p?.type === 'text' && p.truncated && <div className="mt-2 text-xs text-faint">{t('Shortened – use “Open” for the whole file.')}</div>}
      </div>
    </Modal>
  )
}

/** Kacheln an einer gesendeten Nachricht, mit Vorschau per Klick und Menü „Im Finder zeigen“. */
export function MessageAttachments({ list, align = 'end' }: { list: MessageAttachment[]; align?: 'start' | 'end' }) {
  const paths = list.flatMap((a) => (a.kind === 'doc' ? [] : [a.path]))
  const infos = useApi('attachments.info', paths.length ? [paths] : null)
  const [open, setOpenDialog] = useState<MessageAttachment | null>(null)
  const openContent = useOpenContent()
  // Im Projekt: als Tab im Inhalts-Panel; Doc-Anhänge (ohne Datei) und außerhalb: Dialog
  const setOpen = (a: MessageAttachment | null) => {
    if (a && a.kind !== 'doc' && openContent({ kind: 'attachment', path: a.path, title: a.name ?? fileName(a.path), attachment: a })) return
    setOpenDialog(a)
  }
  if (!list.length) return null
  return (
    <div className={cx('flex flex-wrap gap-2', align === 'end' ? 'justify-end' : 'justify-start')}>
      {list.map((a, i) => {
        const info = a.kind === 'doc' ? undefined : infos.data?.find((x) => x.path === a.path)
        return (
          <div key={i} className="group/att relative">
            <AttachmentTile a={a} info={info} onOpen={() => setOpen(a)} />
            {a.kind !== 'doc' && info?.exists && (
              <div className="absolute top-1 right-1 opacity-0 group-hover/att:opacity-100 focus-within:opacity-100">
                <MenuButton
                  label={t('More for this attachment')}
                  className="flex h-6 w-6 items-center justify-center rounded-md border border-line bg-surface text-muted hover:text-ink"
                  items={[
                    { label: t('Preview'), onSelect: () => setOpen(a) },
                    { label: t('Open'), onSelect: () => void invoke('attachments.open', a.path).then((ok) => ok || toast.error(t('This file can’t be opened directly'))) },
                    { label: t('Show in Finder'), onSelect: () => void invoke('attachments.reveal', a.path) }
                  ]}
                >
                  <MoreHorizontal size={13} />
                </MenuButton>
              </div>
            )}
          </div>
        )
      })}
      {open && <PreviewDialog a={open} onClose={() => setOpenDialog(null)} />}
    </div>
  )
}
