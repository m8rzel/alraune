import { useEffect, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { HARNESS_LABELS } from '@shared/types'
import { Composer } from '../components/Composer'
import { ArtifactPreview, ArtifactThumb } from '../components/ArtifactPreview'
import { act, useApi } from '../lib/api'
import { useAllArtifacts, type ArtifactRow } from '../lib/artifacts'
import { useStore } from '../lib/store'
import { agoShort, harnessStyle } from '../lib/format'
import { Button, ProjectIcon } from '../components/ui'

function greeting(): string {
  const h = new Date().getHours()
  if (h < 5) return 'Gute Nacht'
  if (h < 11) return 'Guten Morgen'
  if (h < 18) return 'Guten Tag'
  return 'Guten Abend'
}

export function HomeView() {
  const s = useStore()
  const active = s.projects.filter((p) => !p.archived)
  const [pid, setPid] = useState<string>('')
  useEffect(() => {
    if (!pid && active.length) setPid(s.projectId ?? active[0].id)
  }, [active, pid, s.projectId])
  const project = active.find((p) => p.id === pid)
  const harness = useApi('harness.list', [])
  const cc = harness.data?.find((h) => h.id === 'claude-code')
  const { rows } = useAllArtifacts(active)
  const [preview, setPreview] = useState<ArtifactRow | null>(null)

  const send = async (text: string) => {
    if (!project) {
      s.setDialog({ kind: 'newProject' })
      return false
    }
    s.openProject(project.id)
    await act('chat.send', project.id, text)
  }

  return (
    <main className="flex h-full min-w-0 flex-1 flex-col overflow-y-auto">
      <div className="drag h-[48px] flex-none" />
      <div className="flex flex-1 flex-col items-center justify-center gap-[22px] px-6 pt-4 pb-16">
        <h1 className="m-0 flex items-center gap-3.5 font-serif text-[40px] font-normal tracking-[-0.01em]">
          <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="#C96A4A" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
            <circle cx="12" cy="12" r="2.6" fill="#C96A4A" />
            <ellipse cx="12" cy="12" rx="10" ry="4.2" />
            <ellipse cx="12" cy="12" rx="10" ry="4.2" transform="rotate(60 12 12)" />
            <ellipse cx="12" cy="12" rx="10" ry="4.2" transform="rotate(120 12 12)" />
          </svg>
          {greeting()}
        </h1>
        <div className="flex w-full max-w-[640px] flex-col gap-2">
          <Composer
            size="lg"
            autoFocus
            placeholder={project ? `Was steht in ${project.name} an?` : 'Lege zuerst ein Projekt an, dann geht es los'}
            onSend={send}
          />
          <div className="flex items-center gap-3.5 px-3 text-[13px] text-[#33322F]">
            {active.length > 0 ? (
              <label className="relative flex items-center gap-1.5 rounded-md px-1 py-0.5 hover:bg-[#F5F4F0]">
                {project && <ProjectIcon name={project.name} color={project.color} size={16} />}
                <span>{project?.name ?? 'Projekt'}</span>
                <ChevronDown size={13} className="text-muted" />
                <select aria-label="Projekt wählen" className="absolute inset-0 opacity-0" value={pid} onChange={(e) => setPid(e.target.value)}>
                  {active.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <Button size="sm" variant="secondary" onClick={() => s.setDialog({ kind: 'newProject' })}>
                Neues Projekt
              </Button>
            )}
            {active.length > 0 && (
              <button className="text-muted hover:text-ink" onClick={() => s.setDialog({ kind: 'newProject' })}>
                + Neues Projekt
              </button>
            )}
            <span className="ml-auto flex items-center gap-1.5 rounded-[7px] bg-[#F5F4F0] px-2 py-1" title="Der Koordinator führt das Projekt und verteilt Threads">
              <span className="flex h-3.5 w-3.5 items-center justify-center rounded text-[8px] font-bold" style={{ background: harnessStyle('claude-code').bg, color: harnessStyle('claude-code').fg }}>
                CC
              </span>
              {HARNESS_LABELS['claude-code']}
              <span className="text-muted">· {project?.coordinatorModel ?? cc?.models[0] ?? 'Koordinator'}</span>
            </span>
            <span title="Threads wählen ihre Harness automatisch über das Routing">Auto</span>
          </div>
        </div>

        {rows.length > 0 && (
          <div className="mt-[26px] flex w-full max-w-[640px] flex-col gap-2.5">
            <div className="flex px-1.5 text-[13px] text-muted">
              Neueste Artefakte
              <button className="ml-auto hover:text-ink" onClick={() => s.go('library')}>
                Alle anzeigen
              </button>
            </div>
            <div className="grid grid-cols-3 gap-3">
              {rows.slice(0, 3).map((a) => (
                <button key={a.id} onClick={() => setPreview(a)} className="flex flex-col overflow-hidden rounded-xl border border-line text-left transition-shadow hover:shadow-[0_4px_14px_rgba(0,0,0,0.06)]">
                  <ArtifactThumb kind={a.kind} />
                  <span className="flex items-center gap-1.5 px-2.5 py-[9px] text-[13px]">
                    <span className="min-w-0 flex-1 truncate">{a.title}</span>
                    <span className="text-xs text-faint">{agoShort(a.createdAt)}</span>
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
      {preview && <ArtifactPreview artifact={preview} onClose={() => setPreview(null)} />}
    </main>
  )
}
