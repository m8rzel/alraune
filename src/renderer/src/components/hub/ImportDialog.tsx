// Import in die Bibliothek: HTML-Datei, beliebige Datei oder Link, mit wählbarer Quelle (z. B. ChatGPT, Gemini, v0).
import { useState } from 'react'
import { FileUp } from 'lucide-react'
import { ARTIFACT_SOURCE_LABELS, IMPORT_SOURCES, type ArtifactSource, type HubArtifact } from '@shared/api/hub'
import type { Project } from '@shared/types'
import { act } from '../../lib/api'
import { cx } from '../../lib/format'
import { Button, Field, inputCls, Modal } from '../ui'

export type ImportMode = 'html' | 'file' | 'link'
type Mode = ImportMode
const MODE_LABELS: Record<Mode, string> = { html: 'HTML-Datei', file: 'Datei', link: 'Link' }

export const selectCls = inputCls + ' appearance-none pr-8'

export function ProjectSelect({ projects, value, onChange, label = 'Projekt' }: { projects: Project[]; value: string; onChange: (id: string) => void; label?: string }) {
  return (
    <Field label={label}>
      <select className={selectCls} value={value} onChange={(e) => onChange(e.target.value)}>
        {projects.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
    </Field>
  )
}

export function ImportDialog({
  projects,
  defaultProjectId,
  initialMode = 'html',
  onClose,
  onImported
}: {
  projects: Project[]
  defaultProjectId?: string
  /** Vorgewählte Art (z. B. aus dem „Neu“-Menü der Bibliothek). */
  initialMode?: Mode
  onClose: () => void
  onImported: (a: HubArtifact) => void
}) {
  const [mode, setMode] = useState<Mode>(initialMode)
  const [projectId, setProjectId] = useState(defaultProjectId ?? projects[0]?.id ?? '')
  const [file, setFile] = useState<string | null>(null)
  const [url, setUrl] = useState('')
  const [title, setTitle] = useState('')
  const [source, setSource] = useState<ArtifactSource>(initialMode === 'link' ? 'link' : 'upload')
  const [busy, setBusy] = useState(false)

  const switchMode = (m: Mode) => {
    setMode(m)
    setFile(null)
    if (m === 'link' && source === 'upload') setSource('link')
    if (m !== 'link' && source === 'link') setSource('upload')
  }
  const pick = async () => {
    const f = await act('hub.artifacts.pickFile', { htmlOnly: mode === 'html' })
    if (f) setFile(f)
  }
  const ready = !!projectId && (mode === 'link' ? !!url.trim() : !!file)
  const submit = async () => {
    if (!ready) return
    setBusy(true)
    const a =
      mode === 'link'
        ? await act('hub.artifacts.importLink', { projectId, url, title: title || undefined, source })
        : await act('hub.artifacts.importFile', { projectId, filePath: file!, title: title || undefined, source })
    setBusy(false)
    if (a) onImported(a)
  }

  return (
    <Modal
      title="In die Bibliothek importieren"
      onClose={onClose}
      width={520}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Abbrechen
          </Button>
          <Button variant="primary" disabled={!ready || busy} onClick={() => void submit()}>
            Importieren
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3.5">
        <div role="group" aria-label="Art" className="flex gap-1.5">
          {(Object.keys(MODE_LABELS) as Mode[]).map((m) => (
            <button
              key={m}
              onClick={() => switchMode(m)}
              className={cx('h-[30px] rounded-full border px-3 text-xs font-medium transition-colors', m === mode ? 'border-ink bg-ink text-surface' : 'border-line2 bg-surface text-ink2 hover:bg-hover')}
            >
              {MODE_LABELS[m]}
            </button>
          ))}
        </div>
        {projects.length === 0 ? (
          <div className="text-[13px] text-muted">Lege zuerst ein Projekt an.</div>
        ) : (
          <ProjectSelect projects={projects} value={projectId} onChange={setProjectId} />
        )}
        {mode === 'link' ? (
          <Field label="Adresse">
            <input className={inputCls} placeholder="https://chatgpt.com/canvas/…" value={url} onChange={(e) => setUrl(e.target.value)} />
          </Field>
        ) : (
          <Field label={mode === 'html' ? 'HTML-Datei' : 'Datei'} hint="Höchstens 50 MB. Wird in den Leitstand kopiert.">
            <div className="flex items-center gap-2">
              <Button size="sm" onClick={() => void pick()}>
                <FileUp size={13} /> Wählen …
              </Button>
              <span className="min-w-0 flex-1 truncate text-[13px] text-muted" title={file ?? ''}>
                {file ?? 'Keine Datei gewählt'}
              </span>
            </div>
          </Field>
        )}
        <div className="flex gap-3">
          <Field label="Titel" hint="Leer = Dateiname bzw. Domain">
            <input className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)} />
          </Field>
          <Field label="Quelle">
            <select className={selectCls} value={source} onChange={(e) => setSource(e.target.value as ArtifactSource)}>
              {IMPORT_SOURCES.map((s) => (
                <option key={s} value={s}>
                  {ARTIFACT_SOURCE_LABELS[s]}
                </option>
              ))}
            </select>
          </Field>
        </div>
      </div>
    </Modal>
  )
}
