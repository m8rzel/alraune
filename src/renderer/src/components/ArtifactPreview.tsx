import { useEffect, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import type { Artifact } from '@shared/types'
import { invoke, friendlyError } from '../lib/api'
import { KIND_TINT } from '../lib/artifacts'
import { Modal, Spinner } from './ui'

/** Abgeschottete Vorschau: eigenes Schema, iframe ohne allow-same-origin. */
export function ArtifactPreview({ artifact, onClose }: { artifact: Artifact; onClose: () => void }) {
  const [url, setUrl] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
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
            {KIND_TINT[artifact.kind].label} · Version {artifact.version}
          </span>
        </span>
      }
      onClose={onClose}
      width={Math.min(1100, window.innerWidth - 80)}
    >
      <div className="flex h-[64vh] flex-col overflow-hidden rounded-xl border border-line bg-[#FCFBF9]">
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
        {url && artifact.kind !== 'link' && <iframe title={artifact.title} src={url} sandbox="allow-scripts" className="h-full w-full flex-1 border-0 bg-white" />}
      </div>
    </Modal>
  )
}

/** Skizzierte Kachel wie in den Boards. */
export function ArtifactThumb({ kind, height = 92 }: { kind: Artifact['kind']; height?: number }) {
  const t = KIND_TINT[kind]
  return (
    <span className="flex items-end justify-center px-4 pt-3" style={{ height, background: t.tint }}>
      <span className="flex h-[76%] w-full flex-col gap-1.5 rounded-t-md bg-white p-2.5 shadow-[0_1px_4px_rgba(0,0,0,0.08)]">
        <span className="h-[6px] w-3/5 rounded-[3px]" style={{ background: t.ink }} />
        <span className="h-[4px] w-[90%] rounded-[3px] bg-line" />
        <span className="h-[4px] w-4/5 rounded-[3px] bg-line" />
      </span>
    </span>
  )
}
