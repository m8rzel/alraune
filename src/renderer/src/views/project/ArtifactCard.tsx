// Karte im Verlauf, wenn ein Lauf ein Artefakt angelegt oder geändert hat: Miniatur, Titel, Art, Stand, Öffnen.
// Daten kommen frisch aus dem Hauptprozess (Titel/Version/Boards ändern sich während des Laufs mit).
import { Trash2 } from 'lucide-react'
import type { Message } from '@shared/types'
import { useApi } from '../../lib/api'
import { KIND_TINT } from '../../lib/artifacts'
import { useArtifactLinks } from '../../lib/artifactLinks'
import { ArtifactThumbnail } from '../../components/hub/ArtifactThumbnail'
import { useProjectData } from './ProjectData'

const boardsLabel = (n: number, slides: boolean) => (slides ? `${n} ${n === 1 ? 'Folie' : 'Folien'}` : `${n} ${n === 1 ? 'Board' : 'Boards'}`)

export function ArtifactCard({ m }: { m: Message }) {
  const artifactId = typeof m.meta.artifactId === 'string' ? m.meta.artifactId : null
  const { project } = useProjectData()
  const links = useArtifactLinks()
  const info = useApi(
    'hub.artifacts.card',
    artifactId ? [artifactId] : null,
    (e) =>
      (e.type === 'message.created' && e.message.kind === 'artifact' && e.message.meta.artifactId === artifactId) ||
      (e.type === 'project.updated' && e.projectId === project.id)
  )
  const a = info.data
  // Gelöscht (oder nie da gewesen): ruhig sagen, nichts zum Anklicken
  if (!artifactId || (a === null && !info.loading))
    return (
      <div data-testid="artifact-card-gone" className="flex max-w-[340px] items-center gap-3 rounded-xl border border-dashed border-line3 bg-raised px-3 py-2.5">
        <span className="flex h-10 w-10 flex-none items-center justify-center rounded-lg bg-hover">
          <Trash2 size={15} className="text-faint" />
        </span>
        <span className="min-w-0">
          <span className="block truncate text-[13.5px] text-muted">{titleOf(m.content)}</span>
          <span className="block text-[12px] text-faint">Gibt es nicht mehr</span>
        </span>
      </div>
    )
  if (!a) return <div className="aspect-[16/12] w-full max-w-[340px] animate-pulse rounded-xl border border-line bg-raised" />
  const elsewhere = a.projectId !== project.id
  const kind = a.isDesign ? (a.slides ? 'Folien' : 'Design') : KIND_TINT[a.kind].label
  const detail = a.isDesign ? boardsLabel(a.boards.length, a.slides) : a.version > 1 ? `Version ${a.version}` : null
  return (
    <button
      type="button"
      data-testid="artifact-card"
      onClick={() => links?.open(a.id)}
      disabled={!links}
      title={a.title}
      className="group flex w-full max-w-[340px] flex-col overflow-hidden rounded-xl border border-line bg-raised text-left transition-[border-color,box-shadow] hover:border-line3 hover:shadow-[0_2px_10px_rgba(0,0,0,0.06)]"
    >
      <ArtifactThumbnail id={a.id} version={a.version} kind={a.kind} design={a.isDesign} slides={a.slides} label={kind} className="aspect-[16/10] w-full border-b border-line" />
      <span className="flex w-full items-center gap-2 px-3 py-2.5">
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14px] font-medium text-ink">{a.title}</span>
          <span className="block truncate text-[12px] text-muted">
            {kind}
            {detail ? ` · ${detail}` : ''}
            {elsewhere && a.projectName ? ` · jetzt in ${a.projectName}` : ''}
          </span>
        </span>
        <span className="flex-none rounded-md border border-line px-2.5 py-1 text-[12.5px] text-text2 group-hover:border-line3 group-hover:text-ink">Öffnen</span>
      </span>
    </button>
  )
}

/** Titel aus dem Karten-Text („Titel · Version 3“ → „Titel“) für den Gelöscht-Zustand. */
function titleOf(content: string): string {
  return content.replace(/ · Version \d+$/, '') || 'Artefakt'
}
