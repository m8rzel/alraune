// Detail view of an artifact: preview (current via leitstand-artifact://, older versions sandboxed via srcdoc),
// versions (upload, view, restore) and comments, which go to the creating thread or the project chat.
import { DesignViewer } from './DesignViewer'
import { CurrentMarkdown, PdfWithPins } from './DocPins'
import { CsvTable, PdfFrame, isCsvPath, isPdfPath } from './FilePreviews'
import { Markdown } from '../Markdown'
import { ZoomFrame } from '../ZoomFrame'
import { ZoomImage, useScrollZoom } from '../ScrollZoom'
import { useModelSizes } from './useModelSizes'
import { useArtifactRuntime } from './ArtifactRuntime'
import { useEffect, useRef, useState } from 'react'
import { Columns2, ExternalLink, RotateCcw, Send, Upload, Wand2 } from 'lucide-react'
import type { HarnessId } from '@shared/types'
import { HARNESS_LABELS } from '@shared/types'
import { HarnessChoice } from '../HarnessLogo'
import { useStore } from '../../lib/store'
import { ARTIFACT_SOURCE_LABELS, IMPORT_SOURCES, type ArtifactSource, type ArtifactVersionPreview, type HubArtifact } from '@shared/api/hub'
import { act, friendlyError, invoke, useApi } from '../../lib/api'
import { KIND_TINT } from '../../lib/artifacts'
import { agoShort, cx } from '../../lib/format'
import { toast } from '../../lib/toast'
import { Button, Modal, Spinner, textareaCls } from '../ui'
import { Select, confirmDialog } from '../controls'
import { PRODUCT_NAME } from '@shared/brand'
import { getLocale, t } from '@shared/i18n'

type Tab = 'versions' | 'comments' | 'continue'

/** Task for "Continue with …": harness-neutral via the Leitstand tools, with the drop folder as a fallback. */
export function continueArtifactPrompt(a: Pick<HubArtifact, 'id' | 'title' | 'version' | 'kind'>, wish: string): string {
  const ext = a.kind === 'markdown' ? 'md' : 'html'
  const file = `${a.title.replace(/[^\w\-]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'artifact'}.${ext}`
  return [
    `Revise the artifact "${a.title}" (id ${a.id}, currently version ${a.version}).`,
    '',
    wish.trim(),
    '',
    `Read the current state with artifact_read and save the result with artifact_update as a new version of the same artifact; do not create a new one.`,
    `If you have no ${PRODUCT_NAME} tools, save the complete result as .leitstand/artifacts/${file} in the working folder.`
  ].join('\n')
}

/** Markdown artifacts rendered as in the chat instead of as raw text in the iframe. */
function MarkdownPreview({ id, text }: { id: string; text: string }) {
  const root = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const { z, bar } = useScrollZoom(id, root, scroller)
  return (
    <div ref={root} className="relative flex min-h-0 flex-1 flex-col">
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto bg-surface">
        <div className="mx-auto max-w-[48rem] px-8 py-6" style={{ zoom: z }}>
          <Markdown text={text} />
        </div>
      </div>
      {bar}
    </div>
  )
}

export function CurrentPreview({ artifact, onChanged }: { artifact: HubArtifact; onChanged?: (a: HubArtifact) => void }) {
  if (artifact.isDesign) return <DesignViewer artifactId={artifact.id} version={artifact.version} hasThread={!!artifact.threadId} />
  if (artifact.kind === 'markdown') return <CurrentMarkdown key={artifact.id} artifact={artifact} />
  // 3D model: runs as it is, nothing to edit on the page itself
  if (artifact.isModel) return <CurrentFramePreview artifact={artifact} />
  // Old HTML draft: straight into the editing surface, without a convert button – the first change converts it
  if (artifact.kind === 'html') return <DesignViewer artifactId={artifact.id} version={artifact.version} hasThread={!!artifact.threadId} asDraft />
  // Uploaded CSV: empty in the sandboxed iframe (would be a download); PDF via pdf.js with comment pins
  if (artifact.kind === 'image' || (artifact.kind === 'file' && isCsvPath(artifact.path))) return <OldPreview key={artifact.version} artifactId={artifact.id} version={artifact.version} />
  if (artifact.kind === 'file' && isPdfPath(artifact.path)) return <PdfWithPins key={artifact.id} artifact={artifact} />
  return <CurrentFramePreview artifact={artifact} />
}

function CurrentFramePreview({ artifact }: { artifact: HubArtifact }) {
  const [url, setUrl] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const frame = useRef<HTMLIFrameElement>(null)
  const runtime = useArtifactRuntime(frame, artifact)
  useModelSizes(frame, artifact.id, !!artifact.isModel)
  useEffect(() => {
    setUrl(null)
    setErr(null)
    if (artifact.kind === 'link') return setUrl(artifact.path)
    invoke('artifacts.url', artifact.id)
      .then(setUrl)
      .catch((e) => setErr(friendlyError(e)))
  }, [artifact.id, artifact.version, artifact.kind, artifact.path])
  if (err) return <div className="m-auto text-[13px] text-muted">{err}</div>
  if (!url)
    return (
      <div className="m-auto">
        <Spinner />
      </div>
    )
  if (artifact.kind === 'link')
    return (
      <a href={url} target="_blank" rel="noreferrer" className="m-auto flex items-center gap-2 px-6 text-[14px] break-all underline">
        <ExternalLink size={14} className="flex-none" /> {url}
      </a>
    )
  // Version in the query part so the iframe really reloads after a new version
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <iframe ref={frame} key={artifact.version} title={artifact.title} src={`${url}?v=${artifact.version}${artifact.isModel ? `#lang=${getLocale()}` : ''}`} sandbox="allow-scripts" className="h-full w-full flex-1 border-0 bg-white" />
      {runtime.badge && <div className="absolute top-3 right-3 flex gap-2">{runtime.badge}</div>}
      {runtime.overlay}
    </div>
  )
}

export function OldPreview({ artifactId, version }: { artifactId: string; version: number }) {
  const { data, error } = useApi('hub.artifacts.versionPreview', [artifactId, version])
  const p: ArtifactVersionPreview | undefined = data
  if (error) return <div className="m-auto text-[13px] text-muted">{error}</div>
  if (!p)
    return (
      <div className="m-auto">
        <Spinner />
      </div>
    )
  if (p.kind === 'markdown' && p.markdown !== undefined) return <MarkdownPreview id={artifactId} text={p.markdown} />
  // Design: overview of this version via the sandboxed scheme (boards are relative to it)
  if (p.designUrl) return <DesignViewer artifactId={artifactId} version={version} atVersion={version} />
  if (p.modelUrl) return <iframe key={version} title={t('Version {version}', { version })} src={`${p.modelUrl}#lang=${getLocale()}`} sandbox="allow-scripts" className="h-full w-full flex-1 border-0 bg-white" />
  if (p.csv !== undefined) return <CsvTable text={p.csv} fileTruncated={p.csvTruncated} />
  if (p.kind === 'file' && isPdfPath(p.fileName)) return <PdfFrame artifactId={artifactId} atVersion={version} version={version} title={t('Version {version}', { version })} />
  if (p.html !== undefined) return <ZoomFrame id={artifactId} title={t('Version {version}', { version })} srcDoc={p.html} sandbox="" />
  if (p.dataUrl) return <ZoomImage id={artifactId} src={p.dataUrl} alt={t('Version {version}', { version })} />
  if (p.url)
    return (
      <a href={p.url} target="_blank" rel="noreferrer" className="m-auto flex items-center gap-2 underline">
        <ExternalLink size={14} /> {p.url}
      </a>
    )
  return <div className="m-auto text-[13px] text-muted">{p.fileName ? t('No preview for {name}', { name: p.fileName }) : t('No preview for this file')}</div>
}

export function ArtifactDetail({ artifact: initial, threadTitle, onClose, onChanged }: { artifact: HubArtifact; threadTitle?: string; onClose: () => void; onChanged: () => void }) {
  const s = useStore()
  const [artifact, setArtifact] = useState(initial)
  const [compare, setCompare] = useState(false)
  const [harnessId, setHarnessId] = useState<HarnessId | ''>('')
  const [wish, setWish] = useState('')
  const harness = useApi('harness.list', [], (e) => e.type === 'harness.updated')
  const [tab, setTab] = useState<Tab>('versions')
  const [viewing, setViewing] = useState<number | null>(null)
  const [comment, setComment] = useState('')
  const [busy, setBusy] = useState(false)
  const versions = useApi('hub.artifacts.versions', [artifact.id])
  const comments = useApi('hub.artifacts.comments', [artifact.id])
  const imported = artifact.source !== 'thread' && artifact.source !== 'coordinator'
  const target = artifact.threadId ? (threadTitle ? t('Goes to the thread “{title}”', { title: threadTitle }) : t('Goes to the thread')) : t('Goes to the coordinator in the project chat')

  const changed = (a: HubArtifact) => {
    setArtifact(a)
    setViewing(null)
    versions.reload()
    onChanged()
  }

  const upload = async () => {
    const file = await act('hub.artifacts.pickFile', {})
    if (!file) return
    setBusy(true)
    const a = await act('hub.artifacts.uploadVersion', artifact.id, file)
    setBusy(false)
    if (a) {
      changed(a)
      toast.success(t('Version {version} uploaded', { version: a.version }))
    }
  }
  const restore = async (v: number) => {
    const ok = await confirmDialog(t('The content of version {v} will be saved as new version {next}. The current version stays in the history.', { v, next: artifact.version + 1 }), {
      title: t('Restore version {v}?', { v }),
      confirmLabel: t('Restore')
    })
    if (!ok) return
    const before = artifact.version
    const a = await act('hub.artifacts.restoreVersion', artifact.id, v)
    if (a) {
      changed(a)
      toast.success(a.version === before ? t('Version {v} already matches the current state; nothing created', { v }) : t('Version {v} restored as version {version}', { v, version: a.version }))
    }
  }
  const sendComment = async () => {
    if (!comment.trim()) return
    setBusy(true)
    const c = await act('hub.artifacts.comment', artifact.id, comment)
    setBusy(false)
    if (!c) return
    setComment('')
    comments.reload()
    onChanged()
    if (c.error) toast.error(t('Saved, but not delivered: {error}', { error: c.error }))
    else toast.success(c.deliveredTo === 'thread' ? t('Sent to the thread') : t('Sent to the project chat'))
  }
  const continueWith = async () => {
    if (!wish.trim()) return
    setBusy(true)
    const th = await act('threads.start', {
      projectId: artifact.projectId,
      title: t('Revise {title}', { title: artifact.title }),
      prompt: continueArtifactPrompt(artifact, wish),
      harness: harnessId || undefined
    })
    setBusy(false)
    if (!th) return
    onClose()
    s.openThread(artifact.projectId, th.id, th.title)
  }
  const changeSource = async (src: ArtifactSource) => {
    const a = await act('hub.artifacts.setSource', artifact.id, src)
    if (a) changed(a)
  }

  return (
    <Modal
      title={
        <span className="flex items-center gap-2">
          {artifact.title}
          <span className="text-xs font-normal text-muted">
            {KIND_TINT[artifact.kind].label} · {t('Version {version}', { version: viewing ?? artifact.version })}
            {viewing !== null && viewing !== artifact.version && ` ${t('(older version)')}`}
          </span>
        </span>
      }
      onClose={onClose}
      width={Math.min(1200, window.innerWidth - 80)}
    >
      <div className="flex h-[66vh] gap-4">
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-line bg-[#FCFBF9]">
          {viewing === null || viewing === artifact.version ? (
            <CurrentPreview artifact={artifact} onChanged={changed} />
          ) : compare ? (
            <div className="flex min-h-0 flex-1">
              <div className="flex min-w-0 flex-1 flex-col border-r border-line">
                <div className="border-b border-line px-3 py-1 text-xs text-muted">{t('Version {version}', { version: viewing })}</div>
                <OldPreview artifactId={artifact.id} version={viewing} />
              </div>
              <div className="flex min-w-0 flex-1 flex-col">
                <div className="border-b border-line px-3 py-1 text-xs text-muted">{t('Version {version} (current)', { version: artifact.version })}</div>
                <OldPreview artifactId={artifact.id} version={artifact.version} />
              </div>
            </div>
          ) : (
            <OldPreview artifactId={artifact.id} version={viewing} />
          )}
        </div>
        <aside className="flex w-[300px] flex-none flex-col gap-3">
          <div className="flex items-center gap-2 text-xs text-muted">
            {t('Source')}
            {imported ? (
              <Select
                label={t('Source')}
                size="sm"
                className="h-7 w-auto rounded-md text-xs"
                value={artifact.source}
                onChange={(v) => void changeSource(v as ArtifactSource)}
                options={IMPORT_SOURCES.map((s) => ({ value: s as string, label: t(ARTIFACT_SOURCE_LABELS[s]) }))}
              />
            ) : (
              <span className="font-medium text-ink">{t(ARTIFACT_SOURCE_LABELS[artifact.source])}</span>
            )}
          </div>
          <div className="flex gap-[18px] border-b border-[#F0EEEA]">
            {(['versions', 'comments', 'continue'] as Tab[]).map((id) => (
              <button key={id} onClick={() => setTab(id)} className={cx('-mb-px pb-2 text-[13px]', tab === id ? 'border-b-2 border-ink font-medium' : 'text-muted hover:text-ink')}>
                {id === 'versions' ? t('Versions') : id === 'continue' ? t('Continue editing') : `${t('Comments')}${comments.data?.some((c) => !c.parentId) ? ` (${comments.data.filter((c) => !c.parentId).length})` : ''}`}
              </button>
            ))}
          </div>

          {tab === 'versions' && (
            <div className="flex min-h-0 flex-1 flex-col gap-2">
              {artifact.kind !== 'link' && (
                <Button size="sm" onClick={() => void upload()} disabled={busy}>
                  <Upload size={13} /> {t('Upload new version')}
                </Button>
              )}
              <div className="min-h-0 flex-1 overflow-y-auto">
                {versions.error && <div className="text-[13px] text-muted">{versions.error}</div>}
                {(versions.data ?? []).map((v) => {
                  const current = v.version === artifact.version
                  const shown = (viewing ?? artifact.version) === v.version
                  return (
                    <div key={v.id} className={cx('flex flex-col gap-0.5 rounded-lg px-2.5 py-2', shown && 'bg-[#F3F1EC]')}>
                      <div className="flex items-center gap-2 text-[13px]">
                        <button className="font-medium hover:underline" onClick={() => setViewing(current ? null : v.version)}>
                          {t('Version {version}', { version: v.version })}
                        </button>
                        {current && <span className="rounded-md bg-[#E3F1EA] px-1.5 text-[11px] text-[#2E6B4C]">{t('current')}</span>}
                        <span className="label-mono ml-auto text-xs text-muted">{agoShort(v.createdAt)}</span>
                      </div>
                      {(v.summary ?? v.note) && <div className="text-xs text-text2">{v.summary ?? v.note}</div>}
                      {v.author && <div className="text-xs text-muted">{v.author}</div>}
                      {!current && (
                        <div className="flex flex-wrap gap-x-1 gap-y-0.5 pt-1">
                          <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => (setViewing(v.version), setCompare(false))}>
                            {t('View', undefined, 'look at')}
                          </Button>
                          {artifact.kind !== 'link' && (
                            <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => (setViewing(v.version), setCompare(true))}>
                              <Columns2 size={12} /> {t('Compare')}
                            </Button>
                          )}
                          <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => void restore(v.version)}>
                            <RotateCcw size={12} /> {t('Restore')}
                          </Button>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
              {viewing !== null && viewing !== artifact.version && <div className="text-xs text-muted">{!artifact.isModel && t('Older versions are shown without scripts.')}</div>}
            </div>
          )}

          {tab === 'continue' && (
            <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto">
              <div className="text-xs text-muted">
                {t('A new thread revises the artifact and saves a new version here in the project, with any harness, no matter who created it.')}
              </div>
              <HarnessChoice value={harnessId} onChange={(v) => setHarnessId(v as HarnessId | '')} list={harness.data} autoLabel="Router" />
              <textarea
                aria-label={t('What should change?')}
                rows={5}
                className={textareaCls}
                placeholder={t('What should change?')}
                value={wish}
                onChange={(e) => setWish(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void continueWith()
                }}
              />
              <Button size="sm" variant="primary" disabled={busy || !wish.trim() || artifact.kind === 'link'} onClick={() => void continueWith()}>
                <Wand2 size={13} /> {harnessId ? t('Continue with {harness}', { harness: HARNESS_LABELS[harnessId] }) : t('Continue editing')}
              </Button>
              {artifact.kind === 'link' && <div className="text-xs text-muted">{t('Links have no content in {product}.', { product: PRODUCT_NAME })}</div>}
            </div>
          )}

          {tab === 'comments' && (
            <div className="flex min-h-0 flex-1 flex-col gap-2">
              <div className="min-h-0 flex-1 overflow-y-auto">
                {(comments.data ?? []).length === 0 && <div className="py-2 text-[13px] text-muted">{t('No comments yet.')}</div>}
                {(comments.data ?? []).filter((c) => !c.parentId).map((c) => (
                  <div key={c.id} className="flex flex-col gap-0.5 border-b border-[#F0EEEA] py-2 text-[13px]">
                    <span className="whitespace-pre-wrap">{c.body}</span>
                    <span className="text-xs text-muted">
                      v{c.version} · {agoShort(c.createdAt)} · {c.draft ? t('collected') : c.error ? <span className="text-[#A33A31]">{t('not delivered')}</span> : c.deliveredTo === 'thread' ? t('to thread') : t('to project chat')}
                    </span>
                  </div>
                ))}
              </div>
              <textarea
                aria-label={t('Comment', undefined, 'noun')}
                rows={3}
                className={textareaCls}
                placeholder={t('What should change?')}
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void sendComment()
                }}
              />
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 text-xs text-muted">{target}</span>
                <Button size="sm" variant="primary" disabled={busy || !comment.trim()} onClick={() => void sendComment()}>
                  <Send size={12} /> {t('Send')}
                </Button>
              </div>
            </div>
          )}
        </aside>
      </div>
    </Modal>
  )
}
