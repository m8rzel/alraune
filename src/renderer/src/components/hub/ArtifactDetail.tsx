// Detailansicht eines Artefakts: Vorschau (aktuell über leitstand-artifact://, ältere Versionen abgeschottet per srcdoc),
// Versionen (hochladen, ansehen, wiederherstellen) und Kommentare, die an den erzeugenden Thread bzw. den Projekt-Chat gehen.
import { DesignViewer } from './DesignViewer'
import { CurrentMarkdown, PdfWithPins } from './DocPins'
import { CsvTable, PdfFrame, isCsvPath, isPdfPath } from './FilePreviews'
import { Markdown } from '../Markdown'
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

type Tab = 'versions' | 'comments' | 'continue'

/** Auftrag für „Mit … weiterbearbeiten“: harness-neutral über die Leitstand-Werkzeuge, mit Ablage als Ausweg. */
export function continueArtifactPrompt(a: Pick<HubArtifact, 'id' | 'title' | 'version' | 'kind'>, wish: string): string {
  const ext = a.kind === 'markdown' ? 'md' : 'html'
  const file = `${a.title.replace(/[^\w\-]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'artefakt'}.${ext}`
  return [
    `Überarbeite das Artefakt „${a.title}“ (id ${a.id}, aktuell Version ${a.version}).`,
    '',
    wish.trim(),
    '',
    `Lies den aktuellen Stand mit artifact_read und speichere das Ergebnis mit artifact_update als neue Version desselben Artefakts – nicht neu anlegen.`,
    `Hast du keine ${PRODUCT_NAME}-Werkzeuge, lege das vollständige Ergebnis als .leitstand/artifacts/${file} im Arbeitsordner ab.`
  ].join('\n')
}

/** Markdown-Artefakte gerendert wie im Chat statt als Rohtext im iframe. */
function MarkdownPreview({ text }: { text: string }) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-surface">
      <div className="mx-auto max-w-[48rem] px-8 py-6">
        <Markdown text={text} />
      </div>
    </div>
  )
}

export function CurrentPreview({ artifact, onChanged }: { artifact: HubArtifact; onChanged?: (a: HubArtifact) => void }) {
  if (artifact.isDesign) return <DesignViewer artifactId={artifact.id} version={artifact.version} hasThread={!!artifact.threadId} />
  if (artifact.kind === 'markdown') return <CurrentMarkdown key={artifact.id} artifact={artifact} />
  // Alter HTML-Entwurf: gleich in der Bearbeitungsfläche, ohne Umwandeln-Knopf – die erste Änderung wandelt ihn um
  if (artifact.kind === 'html') return <DesignViewer artifactId={artifact.id} version={artifact.version} hasThread={!!artifact.threadId} asDraft />
  // Hochgeladene CSV: im abgeschotteten iframe leer (wäre ein Download); PDF über pdf.js mit Kommentar-Pins
  if (artifact.kind === 'file' && isCsvPath(artifact.path)) return <OldPreview key={artifact.version} artifactId={artifact.id} version={artifact.version} />
  if (artifact.kind === 'file' && isPdfPath(artifact.path)) return <PdfWithPins key={artifact.id} artifact={artifact} />
  return <CurrentFramePreview artifact={artifact} />
}

function CurrentFramePreview({ artifact }: { artifact: HubArtifact }) {
  const [url, setUrl] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const frame = useRef<HTMLIFrameElement>(null)
  const runtime = useArtifactRuntime(frame, artifact)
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
  // Version im Query-Teil, damit das iframe nach einer neuen Version wirklich neu lädt
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <iframe ref={frame} key={artifact.version} title={artifact.title} src={`${url}?v=${artifact.version}`} sandbox="allow-scripts" className="h-full w-full flex-1 border-0 bg-white" />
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
  if (p.kind === 'markdown' && p.markdown !== undefined) return <MarkdownPreview text={p.markdown} />
  // Design: Übersicht dieser Version über das abgeschottete Schema (Boards liegen relativ dazu)
  if (p.designUrl) return <DesignViewer artifactId={artifactId} version={version} atVersion={version} />
  if (p.csv !== undefined) return <CsvTable text={p.csv} fileTruncated={p.csvTruncated} />
  if (p.kind === 'file' && isPdfPath(p.fileName)) return <PdfFrame artifactId={artifactId} atVersion={version} version={version} title={`Version ${version}`} />
  if (p.html !== undefined) return <iframe title={`Version ${version}`} srcDoc={p.html} sandbox="" className="h-full w-full flex-1 border-0 bg-white" />
  if (p.dataUrl) return <img src={p.dataUrl} alt={`Version ${version}`} className="m-auto max-h-full max-w-full object-contain" />
  if (p.url)
    return (
      <a href={p.url} target="_blank" rel="noreferrer" className="m-auto flex items-center gap-2 underline">
        <ExternalLink size={14} /> {p.url}
      </a>
    )
  return <div className="m-auto text-[13px] text-muted">Keine Vorschau für {p.fileName ?? 'diese Datei'}</div>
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
  const target = artifact.threadId ? `an den Thread${threadTitle ? ` „${threadTitle}“` : ''}` : 'in den Projekt-Chat an den Koordinator'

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
      toast.success(`Version ${a.version} hochgeladen`)
    }
  }
  const restore = async (v: number) => {
    const ok = await confirmDialog(`Der Inhalt von Version ${v} wird als neue Version ${artifact.version + 1} gespeichert. Die aktuelle Version bleibt im Verlauf erhalten.`, {
      title: `Version ${v} wiederherstellen?`,
      confirmLabel: 'Wiederherstellen'
    })
    if (!ok) return
    const before = artifact.version
    const a = await act('hub.artifacts.restoreVersion', artifact.id, v)
    if (a) {
      changed(a)
      toast.success(a.version === before ? `Version ${v} entspricht schon dem aktuellen Stand – nichts angelegt` : `Version ${v} als Version ${a.version} wiederhergestellt`)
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
    if (c.error) toast.error(`Gespeichert, aber nicht zugestellt: ${c.error}`)
    else toast.success(c.deliveredTo === 'thread' ? 'An den Thread geschickt' : 'In den Projekt-Chat geschickt')
  }
  const continueWith = async () => {
    if (!wish.trim()) return
    setBusy(true)
    const t = await act('threads.start', {
      projectId: artifact.projectId,
      title: `${artifact.title} überarbeiten`,
      prompt: continueArtifactPrompt(artifact, wish),
      harness: harnessId || undefined
    })
    setBusy(false)
    if (!t) return
    onClose()
    s.openThread(artifact.projectId, t.id, t.title)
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
            {KIND_TINT[artifact.kind].label} · Version {viewing ?? artifact.version}
            {viewing !== null && viewing !== artifact.version && ' (ältere Version)'}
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
                <div className="border-b border-line px-3 py-1 text-xs text-muted">Version {viewing}</div>
                <OldPreview artifactId={artifact.id} version={viewing} />
              </div>
              <div className="flex min-w-0 flex-1 flex-col">
                <div className="border-b border-line px-3 py-1 text-xs text-muted">Version {artifact.version} (aktuell)</div>
                <OldPreview artifactId={artifact.id} version={artifact.version} />
              </div>
            </div>
          ) : (
            <OldPreview artifactId={artifact.id} version={viewing} />
          )}
        </div>
        <aside className="flex w-[300px] flex-none flex-col gap-3">
          <div className="flex items-center gap-2 text-xs text-muted">
            Quelle
            {imported ? (
              <Select
                label="Quelle"
                size="sm"
                className="h-7 w-auto rounded-md text-xs"
                value={artifact.source}
                onChange={(v) => void changeSource(v as ArtifactSource)}
                options={IMPORT_SOURCES.map((s) => ({ value: s as string, label: ARTIFACT_SOURCE_LABELS[s] }))}
              />
            ) : (
              <span className="font-medium text-ink">{ARTIFACT_SOURCE_LABELS[artifact.source]}</span>
            )}
          </div>
          <div className="flex gap-[18px] border-b border-[#F0EEEA]">
            {(['versions', 'comments', 'continue'] as Tab[]).map((t) => (
              <button key={t} onClick={() => setTab(t)} className={cx('-mb-px pb-2 text-[13px]', tab === t ? 'border-b-2 border-ink font-medium' : 'text-muted hover:text-ink')}>
                {t === 'versions' ? 'Versionen' : t === 'continue' ? 'Weiterbearbeiten' : `Kommentare${comments.data?.some((c) => !c.parentId) ? ` (${comments.data.filter((c) => !c.parentId).length})` : ''}`}
              </button>
            ))}
          </div>

          {tab === 'versions' && (
            <div className="flex min-h-0 flex-1 flex-col gap-2">
              {artifact.kind !== 'link' && (
                <Button size="sm" onClick={() => void upload()} disabled={busy}>
                  <Upload size={13} /> Neue Version hochladen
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
                          Version {v.version}
                        </button>
                        {current && <span className="rounded-md bg-[#E3F1EA] px-1.5 text-[11px] text-[#2E6B4C]">aktuell</span>}
                        <span className="label-mono ml-auto text-xs text-muted">{agoShort(v.createdAt)}</span>
                      </div>
                      {(v.summary ?? v.note) && <div className="text-xs text-text2">{v.summary ?? v.note}</div>}
                      {v.author && <div className="text-xs text-muted">{v.author}</div>}
                      {!current && (
                        <div className="flex flex-wrap gap-x-1 gap-y-0.5 pt-1">
                          <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => (setViewing(v.version), setCompare(false))}>
                            Ansehen
                          </Button>
                          {artifact.kind !== 'link' && (
                            <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => (setViewing(v.version), setCompare(true))}>
                              <Columns2 size={12} /> Vergleichen
                            </Button>
                          )}
                          <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => void restore(v.version)}>
                            <RotateCcw size={12} /> Wiederherstellen
                          </Button>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
              {viewing !== null && viewing !== artifact.version && <div className="text-xs text-muted">Ältere Versionen werden ohne Skripte angezeigt.</div>}
            </div>
          )}

          {tab === 'continue' && (
            <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto">
              <div className="text-xs text-muted">
                Ein neuer Thread überarbeitet das Artefakt und speichert eine neue Version hier im Projekt – mit jeder Harness, unabhängig davon, wer es erstellt hat.
              </div>
              <HarnessChoice value={harnessId} onChange={(v) => setHarnessId(v as HarnessId | '')} list={harness.data} autoLabel="Router" />
              <textarea
                aria-label="Was soll sich ändern?"
                rows={5}
                className={textareaCls}
                placeholder="Was soll sich ändern?"
                value={wish}
                onChange={(e) => setWish(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void continueWith()
                }}
              />
              <Button size="sm" variant="primary" disabled={busy || !wish.trim() || artifact.kind === 'link'} onClick={() => void continueWith()}>
                <Wand2 size={13} /> {harnessId ? `Mit ${HARNESS_LABELS[harnessId]} weiterbearbeiten` : 'Weiterbearbeiten'}
              </Button>
              {artifact.kind === 'link' && <div className="text-xs text-muted">Links haben keinen Inhalt in {PRODUCT_NAME}.</div>}
            </div>
          )}

          {tab === 'comments' && (
            <div className="flex min-h-0 flex-1 flex-col gap-2">
              <div className="min-h-0 flex-1 overflow-y-auto">
                {(comments.data ?? []).length === 0 && <div className="py-2 text-[13px] text-muted">Noch keine Kommentare.</div>}
                {(comments.data ?? []).filter((c) => !c.parentId).map((c) => (
                  <div key={c.id} className="flex flex-col gap-0.5 border-b border-[#F0EEEA] py-2 text-[13px]">
                    <span className="whitespace-pre-wrap">{c.body}</span>
                    <span className="text-xs text-muted">
                      v{c.version} · {agoShort(c.createdAt)} · {c.draft ? 'gesammelt' : c.error ? <span className="text-[#A33A31]">nicht zugestellt</span> : c.deliveredTo === 'thread' ? 'an Thread' : 'an Projekt-Chat'}
                    </span>
                  </div>
                ))}
              </div>
              <textarea
                aria-label="Kommentar"
                rows={3}
                className={textareaCls}
                placeholder="Was soll sich ändern?"
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void sendComment()
                }}
              />
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 text-xs text-muted">Geht {target}</span>
                <Button size="sm" variant="primary" disabled={busy || !comment.trim()} onClick={() => void sendComment()}>
                  <Send size={12} /> Senden
                </Button>
              </div>
            </div>
          )}
        </aside>
      </div>
    </Modal>
  )
}
