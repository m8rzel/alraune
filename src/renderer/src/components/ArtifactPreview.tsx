import { useEffect, useRef, useState } from 'react'
import { t } from '@shared/i18n'
import { ExternalLink } from 'lucide-react'
import type { Artifact } from '@shared/types'
import { invoke, friendlyError } from '../lib/api'
import { KIND_TINT } from '../lib/artifacts'
import { Modal, Spinner } from './ui'
import { useArtifactRuntime } from './hub/ArtifactRuntime'
import { CurrentMarkdown } from './hub/DocPins'

/** Abgeschottete Vorschau: eigenes Schema, iframe ohne allow-same-origin. */
export function ArtifactPreview({ artifact, onClose }: { artifact: Artifact; onClose: () => void }) {
  const [url, setUrl] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  // Live-Seite: dieselbe Brücke wie in der Detailansicht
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
        {url && artifact.kind !== 'link' && artifact.kind !== 'markdown' && <iframe ref={frame} title={artifact.title} src={url} sandbox="allow-scripts" className="h-full w-full flex-1 border-0 bg-white" />}
        {runtime.badge && <div className="absolute top-3 right-3 flex gap-2">{runtime.badge}</div>}
        {runtime.overlay}
      </div>
    </Modal>
  )
}
