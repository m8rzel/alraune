// Result files in the chat: tiles below a reply (images with preview, PDF first page, start of text, otherwise icon
// and size), gallery for browsing, "Files of this chat" and file chips in the reply text. The files stay where
// they are; if one is missing (deleted, another device), the tile appears quietly grayed out.
import { Box, ChevronLeft, ChevronRight, ExternalLink, File, FileArchive, FileAudio, FileImage, FileSpreadsheet, FileText, FileVideo, FolderDown, FolderInput, FolderOpen } from 'lucide-react'
import { t, tn } from '@shared/i18n'
import { createContext, useContext, useEffect, useMemo, useState, type MouseEvent, type ReactNode } from 'react'
import type { ResultFileEntry, ResultFileInfo } from '@shared/api/files'
import { displayPath, formatSize, isMedia, isOpenable, isPlayable, mediaUrl, pathsOf, type ResultFile, type ResultFileKind } from '@shared/result-files'
import { friendlyError, invoke, onUiEvent, useApi } from '../lib/api'
import { cx } from '../lib/format'
import { toast } from '../lib/toast'
import { Select } from './controls'
import { Modal, Spinner } from './ui'
import { Markdown } from './Markdown'

/** From this many files on the reply bundles them ("+ N more") */
const BUNDLE_AT = 6

const nameOf = (p: string) => p.split('/').pop() || p

const KIND_ICON: Record<ResultFileKind, typeof File> = {
  image: FileImage,
  pdf: FileText,
  text: FileText,
  video: FileVideo,
  audio: FileAudio,
  model: Box,
  archive: FileArchive,
  office: FileSpreadsheet,
  other: File
}

/** Thumbnail from the main process – for images, PDFs, videos, 3D and Office; loaded once per path and size */
const thumbCache = new Map<string, Promise<string | null>>()
const THUMB_KINDS = new Set<ResultFileKind>(['image', 'pdf', 'video', 'model', 'office'])

function useThumb(path: string, kind: ResultFileKind, exists: boolean, mtime: number, size = 480): string | null | undefined {
  const [src, setSrc] = useState<string | null | undefined>(undefined)
  useEffect(() => {
    if (!exists || !THUMB_KINDS.has(kind)) {
      setSrc(null)
      return
    }
    let live = true
    // Modification time in the key: a re-rendered image gets a new preview; failures are not remembered
    const key = `${path}|${mtime}|${size}`
    if (!thumbCache.has(key)) {
      if (thumbCache.size > 300) thumbCache.clear()
      thumbCache.set(key, invoke('files.thumbnail', path, size).catch(() => null))
    }
    void thumbCache.get(key)!.then((s) => {
      if (s === null) thumbCache.delete(key)
      if (live) setSrc(s)
    })
    return () => {
      live = false
    }
  }, [path, kind, exists, mtime, size])
  return src
}

function useTextHead(path: string, on: boolean): string | null {
  const [text, setText] = useState<string | null>(null)
  useEffect(() => {
    if (!on) return
    let live = true
    void invoke('files.textHead', path)
      .then((txt) => live && setText(txt))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [path, on])
  return text
}

async function reveal(path: string) {
  if (!(await invoke('files.reveal', path).catch(() => false))) toast.error(t('The file isn’t (or is no longer) on this device'))
}

async function openFile(path: string) {
  if (!(await invoke('files.open', path).catch(() => false))) toast.error(t('This file can’t be opened directly – “Show in Finder” always works'))
}

/** Right click: copy, save, share or show the file itself. Without the file the browser event stays as it is. */
const fileMenu = (path: string) => (e: MouseEvent) => {
  e.preventDefault()
  void invoke('files.menu', path, e.clientX, e.clientY).catch(() => undefined)
}

function missingText(device?: string): string {
  return device ? t('Located on “{device}”', { device }) : t('No longer available')
}

function FileTile({ f, info, root, missingNote, onOpen }: { f: ResultFile; info?: ResultFileInfo; root: string | null; missingNote: string; onOpen: () => void }) {
  const exists = info ? info.exists : true
  const thumb = useThumb(f.path, f.kind, exists, info?.mtime ?? f.mtime)
  const head = useTextHead(f.path, exists && f.kind === 'text')
  const Icon = KIND_ICON[f.kind]
  const name = nameOf(f.path)
  // SSH results: add the host (the file stays there, the preview comes via ssh)
  const sub = exists ? formatSize(info?.size ?? f.size) + (info?.remote ? t(' · on {host}', { host: info.remote }) : '') : missingNote
  const title = displayPath(f.source ?? f.path, root)
  // Images: large preview without frame text
  if (f.kind === 'image' && exists && thumb !== null)
    return (
      <button type="button" onClick={onOpen} onContextMenu={fileMenu(f.path)} title={title} aria-label={t('View {name}', { name })} className="group/rf relative h-[132px] w-[176px] flex-none overflow-hidden rounded-[12px] border border-line bg-raised2 hover:border-line3">
        {thumb ? <img src={thumb} alt="" className="h-full w-full object-cover" /> : <span className="flex h-full items-center justify-center"><Spinner /></span>}
        <span className="absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/55 to-transparent px-2 pt-4 pb-1.5 text-left text-[11.5px] text-white opacity-0 group-hover/rf:opacity-100">{name}</span>
      </button>
    )
  return (
    <button
      type="button"
      onClick={onOpen}
      onContextMenu={exists ? fileMenu(f.path) : undefined}
      title={title}
      className={cx('flex h-[132px] w-[176px] flex-none flex-col overflow-hidden rounded-[12px] border border-line bg-surface text-left', exists ? 'hover:border-line3' : 'opacity-60')}
    >
      <span className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-raised2">
        {thumb ? (
          <img src={thumb} alt="" className="h-full w-full object-contain" />
        ) : head ? (
          <span className="block h-full w-full overflow-hidden px-2.5 py-2 font-mono text-[9.5px] leading-[1.45] whitespace-pre text-muted">{head.slice(0, 600)}</span>
        ) : (
          <Icon size={26} strokeWidth={1.5} className="text-faint" />
        )}
      </span>
      <span className="flex-none border-t border-line-soft px-2.5 py-1.5">
        <span className="block truncate text-[12.5px] font-medium text-ink">{name}</span>
        <span className="block truncate text-[11px] text-muted">{sub}</span>
      </span>
    </button>
  )
}

/** Can the built-in player play it right away? Videos on an SSH target only once a copy is here. */
const playsHere = (f: ResultFile, info?: ResultFileInfo) => (f.kind === 'video' || f.kind === 'audio') && isPlayable(f.path) && (info?.exists ?? true) && (!info?.remote || !!info.cached)

/**
 * An attached image or video, large in the chat. The height is fixed before anything is loaded, otherwise the history
 * jumps while scrolling; the width follows the picture. What cannot be shown falls back to the tile.
 */
function LargeMedia({ f, info, single, onOpen, fallback }: { f: ResultFile; info?: ResultFileInfo; single: boolean; onOpen: () => void; fallback: ReactNode }) {
  const exists = info?.exists ?? true
  const mtime = info?.mtime ?? f.mtime
  const image = f.kind === 'image'
  const src = useThumb(f.path, f.kind, exists && image, mtime, 1400)
  const [failed, setFailed] = useState(false)
  const name = nameOf(f.path)
  if (!exists || failed || (image ? src === null : !playsHere(f, info))) return <>{fallback}</>
  const box = cx('max-w-full flex-none overflow-hidden rounded-[14px] border border-line bg-raised2', single ? 'h-[360px]' : 'h-[240px]')
  if (!image)
    return <video data-testid="chat-video" src={mediaUrl(f.path, mtime)} controls playsInline preload="metadata" aria-label={name} title={name} onError={() => setFailed(true)} onContextMenu={fileMenu(f.path)} className={cx(box, 'min-w-[200px] object-contain')} />
  return (
    <button type="button" data-testid="chat-image" onClick={onOpen} onContextMenu={fileMenu(f.path)} title={name} aria-label={t('View {name}', { name })} className={cx(box, 'flex min-w-[120px] items-center justify-center hover:border-line3')}>
      {src ? <img src={src} alt={name} className="h-full max-w-full object-scale-down" /> : <Spinner />}
    </button>
  )
}

/** Tiles of a reply; bundled from BUNDLE_AT files on. attached: images and videos large instead of as tiles */
export function ResultFilesBlock({ files, root, device, note, attached }: { files: ResultFile[]; root: string | null; device?: string; note?: string; attached?: boolean }) {
  const paths = useMemo(() => files.map((f) => f.path), [files])
  const infos = useApi('files.info', paths.length ? [paths, root] : null)
  const [all, setAll] = useState(false)
  const [open, setOpen] = useState<number | null>(null)
  if (!files.length) return null
  const shown = all || files.length <= BUNDLE_AT ? files : files.slice(0, BUNDLE_AT - 1)
  const rest = files.length - shown.length
  const infoOf = (p: string) => infos.data?.find((x) => x.path === p)
  const missingNote = missingText(device && device !== localDevice() ? device : undefined)
  return (
    <div className="flex flex-col gap-1.5">
      {note && <div className="text-[13px] text-muted">{note}</div>}
      <div className="flex flex-wrap gap-2" aria-label={t('Result files')}>
        {shown.map((f, i) => {
          const tile = <FileTile key={f.path} f={f} info={infoOf(f.path)} root={root} missingNote={missingNote} onOpen={() => setOpen(i)} />
          return attached && isMedia(f) ? <LargeMedia key={f.path} f={f} info={infoOf(f.path)} single={files.length === 1} onOpen={() => setOpen(i)} fallback={tile} /> : tile
        })}
        {rest > 0 && (
          <button type="button" onClick={() => setAll(true)} className="flex h-[132px] w-[110px] flex-none flex-col items-center justify-center gap-1 rounded-[12px] border border-dashed border-line2 text-[13px] text-muted hover:bg-hover hover:text-ink">
            <span className="text-[18px] font-medium text-ink2">+{rest}</span>
            weitere
          </button>
        )}
      </div>
      {open !== null && <FileGallery files={files} root={root} infos={infos.data} missingNote={missingNote} start={open} onClose={() => setOpen(null)} />}
    </div>
  )
}

let deviceName: string | null = null
/** Name of this device (for "Located on …"); loaded once */
function localDevice(): string | null {
  if (deviceName === null) {
    deviceName = ''
    void invoke('app.info')
      .then((i) => (deviceName = i.deviceName))
      .catch(() => undefined)
  }
  return deviceName || null
}
void localDevice()

/** Gallery: large preview, arrow keys browse, Open / Show in Finder */
function FileGallery({ files, root, infos, missingNote, start, onClose }: { files: ResultFile[]; root: string | null; infos?: ResultFileInfo[]; missingNote: string; start: number; onClose: () => void }) {
  const [i, setI] = useState(start)
  const f = files[i]
  const info = infos?.find((x) => x.path === f.path)
  const exists = info?.exists ?? true
  // Large files on an SSH target only come on click; then a new preview (counter in the key)
  const [fetched, setFetched] = useState<Record<string, 'loading' | 'done' | 'failed'>>({})
  const state = fetched[f.path]
  const [progress, setProgress] = useState<Record<string, number>>({})
  useEffect(
    () => onUiEvent((e) => e.type === 'files.progress' && files.some((x) => x.path === e.path) && setProgress((p) => ({ ...p, [e.path]: e.total ? e.received / e.total : 0 }))),
    [files]
  )
  const pct = progress[f.path]
  const big = useThumb(f.path, f.kind, exists, (info?.mtime ?? f.mtime) + (state === 'done' ? 1 : 0), 1600)
  const fetchRemote = async (): Promise<boolean> => {
    setProgress((p) => ({ ...p, [f.path]: 0 }))
    setFetched((s) => ({ ...s, [f.path]: 'loading' }))
    const ok = await invoke('files.fetch', f.path).catch(() => false)
    setFetched((s) => ({ ...s, [f.path]: ok ? 'done' : 'failed' }))
    if (!ok) toast.error(info?.remote ? t('{name} couldn’t be fetched from {host}', { name: nameOf(f.path), host: info.remote }) : t('{name} couldn’t be fetched from the target', { name: nameOf(f.path) }))
    return ok
  }
  // Open and Show fetch a remote file visibly first (with progress) instead of waiting silently
  const afterFetch = (run: (p: string) => Promise<void>) => async () => {
    if (info?.remote && !info.cached && state !== 'done' && !(await fetchRemote())) return
    await run(f.path)
  }
  const head = useTextHead(f.path, exists && f.kind === 'text')
  const Icon = KIND_ICON[f.kind]
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // In the player the arrow keys seek
      if (e.target instanceof HTMLMediaElement) return
      if (e.key === 'ArrowRight') setI((x) => Math.min(files.length - 1, x + 1))
      if (e.key === 'ArrowLeft') setI((x) => Math.max(0, x - 1))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [files.length])
  const [unplayable, setUnplayable] = useState<string | null>(null)
  const plays = unplayable !== f.path && playsHere(f, state === 'done' && info ? { ...info, cached: true } : info)
  const navBtn = 'flex h-8 w-8 items-center justify-center rounded-full border border-line bg-surface text-muted hover:text-ink disabled:opacity-30'
  return (
    <Modal
      title={<span className="truncate" title={displayPath(f.source ?? f.path, root)}>{nameOf(f.path)}</span>}
      onClose={onClose}
      width={900}
      footer={
        <div className="flex w-full items-center gap-2">
          {files.length > 1 && (
            <>
              <button type="button" aria-label={t('Previous file')} disabled={i === 0} onClick={() => setI(i - 1)} className={navBtn}>
                <ChevronLeft size={15} />
              </button>
              <span className="text-[12.5px] text-muted tabular-nums">
                {i + 1} / {files.length}
              </span>
              <button type="button" aria-label={t('Next file')} disabled={i === files.length - 1} onClick={() => setI(i + 1)} className={navBtn}>
                <ChevronRight size={15} />
              </button>
            </>
          )}
          <span className="flex-1" />
          {exists && (
            <button type="button" onClick={() => void afterFetch(reveal)()} className="flex items-center gap-1.5 rounded-lg border border-line px-3 py-1.5 text-[13px] hover:bg-hover">
              <FolderOpen size={14} /> {t('Show in Finder')}
            </button>
          )}
          {exists && isOpenable(f.path) && (
            <button type="button" onClick={() => void afterFetch(openFile)()} className="flex items-center gap-1.5 rounded-lg border border-line px-3 py-1.5 text-[13px] hover:bg-hover">
              <ExternalLink size={14} /> {t('Open with default app')}
            </button>
          )}
        </div>
      }
    >
      {/* Modal without a fixed height: at most 76vh, minus header and footer (together a good 140 px) */}
      <div className="flex h-[min(62vh,calc(76vh-150px))] min-h-[180px] items-center justify-center overflow-auto rounded-lg bg-raised2">
        {!exists ? (
          <div className="flex flex-col items-center gap-2 text-[13px] text-muted">
            <Icon size={32} strokeWidth={1.4} className="text-faint" />
            {missingNote}
          </div>
        ) : plays ? (
          <video key={f.path} src={mediaUrl(f.path, info?.mtime ?? f.mtime)} controls autoPlay playsInline aria-label={nameOf(f.path)} onError={() => setUnplayable(f.path)} onContextMenu={fileMenu(f.path)} className="max-h-full max-w-full" />
        ) : big ? (
          <img src={big} alt={nameOf(f.path)} onContextMenu={fileMenu(f.path)} className="max-h-full max-w-full object-contain" />
        ) : head !== null && f.kind === 'text' && /\.(md|markdown)$/i.test(f.path) ? (
          <div className="selectable h-full w-full overflow-auto bg-surface px-8 py-6">
            <Markdown text={head} className="mx-auto max-w-[760px]" />
          </div>
        ) : head !== null && f.kind === 'text' ? (
          <pre className="selectable m-0 h-full w-full overflow-auto p-4 font-mono text-[12px] leading-[1.55] whitespace-pre-wrap text-ink2">{head}</pre>
        ) : state === 'loading' && pct !== undefined ? (
          <div className="flex w-[240px] flex-col items-center gap-2 text-[13px] text-muted">
            <span>{info?.remote ? t('Fetching from {host} … {percent} %', { host: info.remote, percent: Math.round(pct * 100) }) : t('Fetching from the target … {percent} %', { percent: Math.round(pct * 100) })}</span>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-line2" role="progressbar" aria-valuenow={Math.round(pct * 100)} aria-valuemin={0} aria-valuemax={100}>
              <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${Math.round(pct * 100)}%` }} />
            </div>
          </div>
        ) : big === undefined || state === 'loading' ? (
          <Spinner />
        ) : info?.remote && !info.cached && state !== 'done' ? (
          <div className="flex flex-col items-center gap-2.5 text-[13px] text-muted">
            <Icon size={36} strokeWidth={1.4} className="text-faint" />
            <span>
              {t('{size} · located on {host}', { size: formatSize(f.size), host: info.remote })}
            </span>
            <button type="button" onClick={() => void fetchRemote()} className="flex items-center gap-1.5 rounded-lg border border-line px-3 py-1.5 text-[13px] text-ink hover:bg-hover">
              <FolderDown size={14} /> {t('Fetch here and view')}
            </button>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-2 text-[13px] text-muted">
            <Icon size={36} strokeWidth={1.4} className="text-faint" />
            <span>{t('{size} · no preview', { size: formatSize(f.size) })}</span>
          </div>
        )}
      </div>
    </Modal>
  )
}

/** "Files of this chat": all results, save to a folder, take over into the project */
export function ChatFilesDialog({ threadId, projects, onClose }: { threadId: string; projects?: { id: string; name: string }[]; onClose: () => void }) {
  const list = useApi('files.ofThread', [threadId])
  const inText = useApi('files.inText', [threadId])
  const files: ResultFileEntry[] = useMemo(() => {
    const out = [...(list.data ?? [])]
    for (const g of inText.data ?? []) for (const f of g.files) if (!out.some((x) => x.path === f.path)) out.push({ ...f, threadId, root: null, exists: true })
    return out
  }, [list.data, inText.data, threadId])
  const present = files.filter((f) => f.exists).map((f) => f.path)
  const [target, setTarget] = useState('')
  const save = async () => {
    const n = await invoke('files.saveTo', present).catch((e) => (toast.error(friendlyError(e)), 0))
    if (n) toast.success(tn(n, '{count} file saved', '{count} files saved'))
  }
  const adopt = async () => {
    if (!target) return
    const n = await invoke('files.copyToProject', present, target).catch((e) => (toast.error(friendlyError(e)), 0))
    if (n) toast.success(tn(n, '{count} file copied to the project’s “Ergebnisse” folder', '{count} files copied to the project’s “Ergebnisse” folder'))
  }
  return (
    <Modal
      title={t('Files in this chat')}
      onClose={onClose}
      width={720}
      footer={
        present.length ? (
          <div className="flex w-full flex-wrap items-center gap-2">
            <button type="button" onClick={() => void save()} className="flex items-center gap-1.5 rounded-lg border border-line px-3 py-1.5 text-[13px] hover:bg-hover">
              <FolderDown size={14} /> {t('Save to folder …')}
            </button>
            {projects && projects.length > 0 && (
              <span className="ml-auto flex items-center gap-2">
                <Select value={target} onChange={setTarget} label={t('Project')} placeholder={t('Choose project …')} size="sm" width={200} options={projects.map((p) => ({ value: p.id, label: p.name }))} />
                <button type="button" disabled={!target} onClick={() => void adopt()} className="flex items-center gap-1.5 rounded-lg border border-line px-3 py-1.5 text-[13px] hover:bg-hover disabled:opacity-40">
                  <FolderInput size={14} /> {t('Add to project')}
                </button>
              </span>
            )}
          </div>
        ) : undefined
      }
    >
      {list.data === undefined ? (
        <div className="flex justify-center py-10">
          <Spinner />
        </div>
      ) : files.length ? (
        <div className="max-h-[60vh] overflow-auto">
          <ResultFilesBlock files={files} root={files[0]?.root ?? null} />
        </div>
      ) : (
        <div className="py-8 text-center text-[13px] text-muted">{t('No files have been created in this chat yet.')}</div>
      )}
    </Modal>
  )
}

// ---------------------------------------------------------------------------------------------
// File chips in the reply text: `renders/a.png` or /path/to/file.pdf becomes clickable if the chat knows the file

interface FileMarks {
  resolve: (raw: string) => ResultFile | null
  open: (f: ResultFile) => void
}

const FileMarksContext = createContext<FileMarks | null>(null)

export function FileMarksProvider({ files, root, children }: { files: ResultFile[]; root: string | null; children: ReactNode }) {
  const [open, setOpen] = useState<ResultFile | null>(null)
  const value = useMemo<FileMarks>(() => {
    const byPath = new Map(files.flatMap((f) => pathsOf(f).map((p) => [p, f] as const)))
    const byName = new Map<string, ResultFile | null>()
    for (const f of files) byName.set(nameOf(f.path), byName.has(nameOf(f.path)) ? null : f)
    return {
      resolve: (raw) => {
        const t = raw.trim().replace(/^\.\//, '')
        if (!t || /\s{2,}|\n/.test(t)) return null
        return byPath.get(t) ?? (root ? byPath.get(`${root.replace(/\/$/, '')}/${t}`) : undefined) ?? (t.includes('/') ? null : byName.get(t) ?? null)
      },
      open: setOpen
    }
  }, [files, root])
  return (
    <FileMarksContext.Provider value={value}>
      {children}
      {open && <FileGallery files={[open]} root={root} missingNote="Nicht mehr vorhanden" start={0} onClose={() => setOpen(null)} />}
    </FileMarksContext.Provider>
  )
}

/** Inline code or link as a file chip if the chat knows the file – otherwise as before (fallback) */
export function FileMark({ raw, children, fallback }: { raw: string; children: ReactNode; fallback: ReactNode }) {
  const ctx = useContext(FileMarksContext)
  const f = ctx?.resolve(raw)
  if (!ctx || !f) return <>{fallback}</>
  const Icon = KIND_ICON[f.kind]
  return (
    <button type="button" onClick={() => ctx.open(f)} title={t('View file')} className="md-file-mark inline-flex items-center gap-1 rounded-md border border-line bg-raised2 px-1.5 py-px align-baseline font-mono text-[0.88em] text-ink hover:border-line3">
      <Icon size={12} className="flex-none text-muted" />
      {children}
    </button>
  )
}
