// Import into the library: HTML file, any file or link, with a selectable source (e.g. ChatGPT, Gemini, v0).
import { useState } from 'react'
import { FileUp } from 'lucide-react'
import { ARTIFACT_SOURCE_LABELS, IMPORT_SOURCES, type ArtifactSource, type HubArtifact } from '@shared/api/hub'
import type { Project } from '@shared/types'
import { act } from '../../lib/api'
import { cx } from '../../lib/format'
import { Button, Field, inputCls, Modal } from '../ui'
import { Select } from '../controls'
import { PRODUCT_NAME } from '@shared/brand'
import { t } from '@shared/i18n'

export type ImportMode = 'html' | 'file' | 'link'
type Mode = ImportMode
const MODE_LABELS: Record<Mode, string> = { html: 'HTML file', file: 'File', link: 'Link' } // translated with context 'kind'

export const selectCls = inputCls + ' appearance-none pr-8'

export function ProjectSelect({ projects, value, onChange, label }: { projects: Pick<Project, 'id' | 'name'>[]; value: string; onChange: (id: string) => void; label?: string }) {
  return (
    <Field label={label ?? t('Project')}>
      <Select label={t('Project')} value={value} onChange={onChange} options={projects.map((p) => ({ value: p.id, label: p.name }))} />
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
  /** Preselected kind (e.g. from the library's "New" menu). */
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
      title={t('Import to library')}
      onClose={onClose}
      width={520}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button variant="primary" disabled={!ready || busy} onClick={() => void submit()}>
            {t('Import', undefined, 'library')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3.5">
        <div role="group" aria-label={t('Type', undefined, 'import')} className="flex gap-1.5">
          {(Object.keys(MODE_LABELS) as Mode[]).map((m) => (
            <button
              key={m}
              onClick={() => switchMode(m)}
              className={cx('h-[30px] rounded-full border px-3 text-xs font-medium transition-colors', m === mode ? 'border-ink bg-ink text-surface' : 'border-line2 bg-surface text-ink2 hover:bg-hover')}
            >
              {t(MODE_LABELS[m], undefined, 'kind')}
            </button>
          ))}
        </div>
        {projects.length === 0 ? (
          <div className="text-[13px] text-muted">{t('Create a project first.')}</div>
        ) : (
          <ProjectSelect projects={projects} value={projectId} onChange={setProjectId} />
        )}
        {mode === 'link' ? (
          <Field label={t('Address')}>
            <input className={inputCls} placeholder="https://chatgpt.com/canvas/…" value={url} onChange={(e) => setUrl(e.target.value)} />
          </Field>
        ) : (
          <Field label={mode === 'html' ? t('HTML file') : t('File', undefined, 'kind')} hint={t('Up to 50 MB. Copied into {product}.', { product: PRODUCT_NAME })}>
            <div className="flex items-center gap-2">
              <Button size="sm" onClick={() => void pick()}>
                <FileUp size={13} /> {t('Choose …')}
              </Button>
              <span className="min-w-0 flex-1 truncate text-[13px] text-muted" title={file ?? ''}>
                {file ?? t('No file chosen')}
              </span>
            </div>
          </Field>
        )}
        <div className="flex gap-3">
          <Field label={t('Title')} hint={t('Empty = file name or domain')}>
            <input className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)} />
          </Field>
          <Field label={t('Source')}>
            <Select
              label={t('Source')}
              value={source}
              onChange={(v) => setSource(v as ArtifactSource)}
              options={IMPORT_SOURCES.map((s) => ({ value: s as string, label: t(ARTIFACT_SOURCE_LABELS[s]) }))}
            />
          </Field>
        </div>
      </div>
    </Modal>
  )
}
