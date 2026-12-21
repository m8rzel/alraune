// Karte im Verlauf, wenn ein Lauf ein Artefakt angelegt oder geändert hat – kompakt wie in claude.ai: eine flache Zeile
// mit kleiner Miniatur links, Titel und Art daneben; die ganze Karte öffnet das Artefakt rechts.
// Daten kommen frisch aus dem Hauptprozess (Titel/Version/Boards ändern sich während des Laufs mit).
import { Trash2 } from 'lucide-react'
import type { Message } from '@shared/types'
import { useApi } from '../../lib/api'
import { KIND_TINT } from '../../lib/artifacts'
import { useArtifactLinks } from '../../lib/artifactLinks'
import { ArtifactThumbnail } from '../../components/hub/ArtifactThumbnail'
import { useProjectData } from './ProjectData'
import { t, tn } from '@shared/i18n'

const boardsLabel = (n: number, slides: boolean) => (slides ? tn(n, '{count} slide', '{count} slides') : tn(n, '{count} board', '{count} boards'))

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
      <div data-testid="artifact-card-gone" className="flex h-[68px] w-full max-w-[360px] items-center gap-3 rounded-xl border border-dashed border-line3 bg-raised px-2.5">
        <span className="flex h-12 w-12 flex-none items-center justify-center rounded-lg bg-hover">
          <Trash2 size={15} className="text-faint" />
        </span>
        <span className="min-w-0">
          <span className="block truncate text-[13.5px] text-muted">{titleOf(m.content)}</span>
          <span className="block text-[12px] text-faint">{t('No longer exists')}</span>
        </span>
      </div>
    )
  if (!a) return <div className="h-[68px] w-full max-w-[360px] animate-pulse rounded-xl border border-line bg-raised" />
  const elsewhere = a.projectId !== project.id
  const kind = a.whiteboard ? t('Whiteboard') : a.isDesign ? (a.slides ? t('Slides') : t('Design')) : KIND_TINT[a.kind].label
  const detail = a.whiteboard
    ? tn(a.notes ?? 0, '{count} element', '{count} elements')
    : a.isDesign
      ? boardsLabel(a.boards.length, a.slides)
      : a.version > 1
        ? t('Version {v}', { v: a.version })
        : null
  return (
    <button
      type="button"
      data-testid="artifact-card"
      onClick={() => links?.open(a.id)}
      disabled={!links}
      title={a.title}
      className="flex h-[68px] w-full max-w-[360px] items-center gap-3 rounded-xl border border-line bg-raised px-2.5 text-left transition-[background-color,border-color,box-shadow] hover:border-line3 hover:bg-hover hover:shadow-[0_1px_6px_rgba(0,0,0,0.05)] focus-visible:outline-2 focus-visible:outline-accent"
    >
      <ArtifactThumbnail id={a.id} version={a.version} kind={a.kind} design={a.isDesign} slides={a.slides} className="h-12 w-14 flex-none rounded-lg" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[14px] font-medium text-ink">{a.title}</span>
        <span className="block truncate text-[12px] text-muted">
          {kind}
          {detail ? ` · ${detail}` : ''}
          {elsewhere && a.projectName ? ` · ${t('now in {project}', { project: a.projectName })}` : ''}
        </span>
      </span>
    </button>
  )
}

/** Titel aus dem Karten-Text („Titel · Version 3“ → „Titel“) für den Gelöscht-Zustand. */
function titleOf(content: string): string {
  return content.replace(/ · Version \d+$/, '') || t('Artifact')
}
