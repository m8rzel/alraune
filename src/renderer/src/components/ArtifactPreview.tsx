import { useEffect, useRef, useState } from 'react'
import { getLocale, t } from '@shared/i18n'
import { ExternalLink } from 'lucide-react'
import type { Artifact } from '@shared/types'
import { invoke, friendlyError, useApi } from '../lib/api'
import { forgetArtifactZoom } from '../lib/contentTabs'
import { KIND_TINT } from '../lib/artifacts'
import { Modal, Spinner } from './ui'
import { useArtifactRuntime } from './hub/ArtifactRuntime'
import { CurrentMarkdown, PdfWithPins } from './hub/DocPins'
import { DesignViewer } from './hub/DesignViewer'
import { CsvTable, isCsvPath, isPdfPath } from './hub/FilePreviews'
import { ZoomFrame } from './ZoomFrame'
import { ZoomImage } from './ScrollZoom'

const Loading = () => (
  <div className="m-auto">
    <Spinner />
  </div>
)

/** Image or table: content of the file instead of a page */
function FileContent({ artifact }: { artifact: Artifact }) {
  const { data, error } = useApi('hub.artifacts.versionPreview', [artifact.id, artifact.version])
  if (error) return <div className="m-auto px-6 text-center text-[13px] text-muted">{error}</div>
  if (!data) return <Loading />
  if (data.dataUrl) return <ZoomImage id={artifact.id} src={data.dataUrl} alt={artifact.title} />
  if (data.csv !== undefined) return <CsvTable text={data.csv} fileTruncated={data.csvTruncated} />
  return <div className="m-auto text-[13px] text-muted">{t('No preview for this file')}</div>
}

/** View of a file artifact (PDF, image, table), the same on this and on another computer; null = shown as a page */
export function artifactFileView(artifact: Artifact, remote = false) {
  if (artifact.kind === 'image' || isCsvPath(artifact.path)) return <FileContent key={artifact.version} artifact={artifact} />
  if (artifact.kind === 'file' && isPdfPath(artifact.path)) return <PdfWithPins key={artifact.id} artifact={artifact} remote={remote} />
  return null
}

/** HTML of another computer: design in the normal view (read-only), 3D model as it is, any other page with zoom */
function PeerPage({ artifact }: { artifact: Artifact }) {
  const card = useApi('hub.artifacts.card', [artifact.id])
  const src = `leitstand-artifact://${artifact.id}/?v=${artifact.version}#lang=${getLocale()}`
  if (!card.data && !card.error && card.data !== null) return <Loading />
  if (card.data?.isDesign) return <DesignViewer artifactId={artifact.id} version={artifact.version} atVersion={artifact.version} remote />
  // Turning and zooming is part of the model itself
  if (card.data?.isModel) return <iframe title={artifact.title} src={src} sandbox="allow-scripts" className="min-h-0 w-full flex-1 border-0 bg-white" />
  return <ZoomFrame id={artifact.id} title={artifact.title} src={src} />
}

/** Artifact of another computer, delivered from there through the same scheme */
export function PeerArtifactFrame({ artifact }: { artifact: Artifact }) {
  if (artifact.kind === 'link')
    return (
      <a href={artifact.path} target="_blank" rel="noreferrer" className="m-auto flex items-center gap-2 text-[14px] underline">
        <ExternalLink size={14} /> {artifact.path}
      </a>
    )
  if (artifact.kind === 'html') return <PeerPage artifact={artifact} />
  return artifactFileView(artifact, true) ?? <ZoomFrame id={artifact.id} title={artifact.title} src={`leitstand-artifact://${artifact.id}/?v=${artifact.version}`} reflow={artifact.kind === 'markdown'} />
}

/** Preview dialog. elsewhere: the artifact is on another computer */
export function ArtifactPreview({ elsewhere, ...props }: { artifact: Artifact; elsewhere?: boolean; onClose: () => void }) {
  const { id, projectId } = props.artifact
  useEffect(() => () => forgetArtifactZoom(projectId, id), [id, projectId])
  if (!elsewhere) return <OwnArtifactPreview {...props} />
  return (
    <Modal title={props.artifact.title} onClose={props.onClose} width={Math.min(1100, window.innerWidth - 80)}>
      <div className="flex h-[64vh] flex-col overflow-hidden rounded-xl border border-line bg-[#FCFBF9]">
        <PeerArtifactFrame artifact={props.artifact} />
      </div>
    </Modal>
  )
}

/** Sandboxed preview: its own scheme, iframe without allow-same-origin. */
function OwnArtifactPreview({ artifact, onClose }: { artifact: Artifact; onClose: () => void }) {
  const [url, setUrl] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  // Live page: the same bridge as in the detail view
  const frame = useRef<HTMLIFrameElement>(null)
  const runtime = useArtifactRuntime(frame, artifact)
  useEffect(() => {
    if (artifact.kind === 'link') {
      setUrl(artifact.path)
      return
    }
    invoke('artifacts.url', artifact.id)
      .then(setUrl)
      .catch((e) => setErr(friendlyError(e)))
  }, [artifact])
  return (
    <Modal
      title={
        <span className="flex items-center gap-2">
          {artifact.title}
          <span className="text-xs font-normal text-muted">
            {t('{kind} · Version {version}', { kind: KIND_TINT[artifact.kind].label, version: artifact.version })}
          </span>
        </span>
      }
      onClose={onClose}
      width={Math.min(1100, window.innerWidth - 80)}
    >
      <div className="relative flex h-[64vh] flex-col overflow-hidden rounded-xl border border-line bg-[#FCFBF9]">
        {err && <div className="m-auto text-[13px] text-muted">{err}</div>}
        {!err && !url && (
          <div className="m-auto">
            <Spinner />
          </div>
        )}
        {url && artifact.kind === 'link' && (
          <a href={url} target="_blank" rel="noreferrer" className="m-auto flex items-center gap-2 text-[14px] underline">
            <ExternalLink size={14} /> {url}
          </a>
        )}
        {url && artifact.kind === 'markdown' && <CurrentMarkdown artifact={artifact} />}
        {url && artifact.kind !== 'link' && artifact.kind !== 'markdown' && (artifactFileView(artifact) ?? <ZoomFrame id={artifact.id} frameRef={frame} title={artifact.title} src={url} />)}
        {runtime.badge && <div className="absolute top-3 right-3 flex gap-2">{runtime.badge}</div>}
        {runtime.overlay}
      </div>
    </Modal>
  )
}
