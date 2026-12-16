import { useEffect, useMemo, useState } from 'react'
import { MessageSquareText, Plus, Search } from 'lucide-react'
import { ARTIFACT_SOURCE_LABELS, type ArtifactSource, type HubArtifact } from '@shared/api/hub'
import { HARNESS_LABELS, type Thread } from '@shared/types'
import { ArtifactThumb } from '../components/ArtifactPreview'
import { HeaderLead } from '../components/HeaderLead'
import { ArtifactDetail } from '../components/hub/ArtifactDetail'
import { ImportDialog, selectCls } from '../components/hub/ImportDialog'
import { Button, Empty, Spinner } from '../components/ui'
import { invoke, onUiEvent, useApi } from '../lib/api'
import { KIND_TINT } from '../lib/artifacts'
import { useStore } from '../lib/store'
import { agoShort, cx } from '../lib/format'

/** Threads aller Projekte, für Quelle und Kommentar-Ziel. */
function useThreadMap(projectIds: string[]): Map<string, Thread> {
  const [map, setMap] = useState<Map<string, Thread>>(new Map())
  const [tick, setTick] = useState(0)
  useEffect(() => onUiEvent((e) => e.type === 'thread.updated' && setTick((t) => t + 1)), [])
  const key = projectIds.join(',')
  useEffect(() => {
    let alive = true
    Promise.all(projectIds.map((p) => invoke('threads.list', p).catch(() => [] as Thread[]))).then((all) => {
      if (alive) setMap(new Map(all.flat().map((t) => [t.id, t])))
    })
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, tick])
  return map
}

export function LibraryView() {
  const s = useStore()
  const projects = s.projects.filter((p) => !p.archived)
  const arts = useApi('hub.artifacts.list', [null], (e) => (e.type === 'message.created' && e.message.kind === 'artifact') || e.type === 'project.updated')
  const threads = useThreadMap(projects.map((p) => p.id))
  const rows = arts.data ?? []
  const [src, setSrc] = useState<ArtifactSource | 'all'>('all')
  const [projectId, setProjectId] = useState<string>('all')
  const [kind, setKind] = useState<string>('all')
  const [q, setQ] = useState('')
  const [open, setOpen] = useState<HubArtifact | null>(null)
  const [importing, setImporting] = useState(false)

  const sources = useMemo(() => [...new Set(rows.map((a) => a.source))], [rows])
  // Aus der Suche (⌘K): Artefakt direkt öffnen
  const { focus, clearFocus } = s
  useEffect(() => {
    if (focus?.kind !== 'artifact' || !arts.data) return
    const hit = arts.data.find((a) => a.id === focus.id)
    if (hit) setOpen(hit)
    clearFocus()
  }, [focus, arts.data, clearFocus])
  const projectName = (id: string) => s.projects.find((p) => p.id === id)?.name ?? ''
  const list = rows.filter(
    (a) => (src === 'all' || a.source === src) && (kind === 'all' || a.kind === kind) && (projectId === 'all' || a.projectId === projectId) && (!q.trim() || a.title.toLowerCase().includes(q.trim().toLowerCase()))
  )
  const badge = (a: HubArtifact) => {
    const t = a.threadId ? threads.get(a.threadId) : undefined
    return t ? (HARNESS_LABELS[t.harness] ?? t.harness) : ARTIFACT_SOURCE_LABELS[a.source]
  }

  return (
    <main className="flex min-w-0 flex-1 flex-col">
      <div className="drag flex h-12 flex-none items-center px-4">
        <HeaderLead />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-[880px] flex-col gap-[22px] px-8 pt-2 pb-10">
          <div className="flex items-center gap-3">
            <h1 className="m-0 font-serif text-[30px] font-normal">Deine Bibliothek</h1>
            <label className="ml-auto flex h-[34px] w-[220px] items-center gap-2 rounded-[9px] bg-[#F5F4F0] px-2.5 text-[13px] text-faint focus-within:shadow-[0_0_0_3px_rgba(201,106,74,0.14)]">
              <Search size={14} />
              <input aria-label="Suchen" placeholder="Suchen" value={q} onChange={(e) => setQ(e.target.value)} className="min-w-0 flex-1 border-0 bg-transparent text-ink outline-none placeholder:text-faint" />
            </label>
            <Button variant="primary" onClick={() => setImporting(true)} disabled={projects.length === 0}>
              <Plus size={14} /> Importieren
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-[18px] border-b border-[#F0EEEA]">
            <span className="border-b-2 border-ink pb-2.5 text-[14px] font-medium">Artefakte</span>
            <span className="ml-auto pb-2 text-[13px] text-muted">{rows.length} insgesamt</span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <div role="group" aria-label="Quelle" className="flex flex-wrap gap-1.5">
              {(['all', ...sources] as const).map((x) => (
                <button
                  key={x}
                  onClick={() => setSrc(x)}
                  className={cx('h-[30px] rounded-full border px-3 text-xs font-medium transition-colors', x === src ? 'border-ink bg-ink text-white' : 'border-[#E3E1DB] bg-white text-[#33322F] hover:bg-[#F7F6F3]')}
                >
                  {x === 'all' ? 'Alle' : ARTIFACT_SOURCE_LABELS[x]}
                </button>
              ))}
            </div>
            <select aria-label="Typ" className={cx(selectCls, 'ml-auto h-[30px] w-[130px] rounded-full text-xs')} value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="all">Alle Typen</option>
              {Object.entries(KIND_TINT).map(([k, v]) => (
                <option key={k} value={k}>
                  {v.label}
                </option>
              ))}
            </select>
            <select aria-label="Projekt" className={cx(selectCls, 'h-[30px] w-[200px] rounded-full text-xs')} value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="all">Alle Projekte</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          {arts.loading && !arts.data && (
            <div className="flex justify-center py-10">
              <Spinner />
            </div>
          )}
          {arts.data && list.length === 0 && (
            <Empty title={rows.length ? 'Nichts passt zum Filter' : 'Noch keine Artefakte'}>
              Bitte in einem Thread um eine HTML-Seite, ein Dokument oder einen Entwurf – oder importiere eine Datei oder einen Link. Alle Ergebnisse aus allen Projekten landen hier.
            </Empty>
          )}
          {arts.error && !arts.data && <Empty title="Bibliothek nicht verfügbar">{arts.error}</Empty>}
          <div className="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-[18px]">
            {list.map((a) => (
              <button key={a.id} onClick={() => setOpen(a)} className="group flex flex-col gap-1.5 text-left">
                <div className="relative overflow-hidden rounded-xl transition-shadow group-hover:shadow-[0_6px_18px_rgba(0,0,0,0.07)]">
                  <ArtifactThumb kind={a.kind} height={150} />
                  <span className="absolute top-2.5 left-2.5 rounded-md bg-white px-[7px] py-0.5 text-[11px] font-medium text-[#33322F] shadow-[0_1px_2px_rgba(0,0,0,0.08)]">{badge(a)}</span>
                  {a.commentCount > 0 && (
                    <span className="absolute top-2.5 right-2.5 flex items-center gap-1 rounded-md bg-white px-[7px] py-0.5 text-[11px] text-[#33322F] shadow-[0_1px_2px_rgba(0,0,0,0.08)]">
                      <MessageSquareText size={11} /> {a.commentCount}
                    </span>
                  )}
                </div>
                <span className="truncate px-1 text-[14px] font-medium">{a.title}</span>
                <span className="px-1 text-xs text-muted">
                  {KIND_TINT[a.kind].label} · v{a.version} · {agoShort(a.createdAt)} · {projectName(a.projectId)}
                </span>
              </button>
            ))}
          </div>
        </div>
      </div>
      {open && (
        <ArtifactDetail
          key={open.id}
          artifact={open}
          threadTitle={open.threadId ? threads.get(open.threadId)?.title : undefined}
          onClose={() => setOpen(null)}
          onChanged={arts.reload}
        />
      )}
      {importing && (
        <ImportDialog
          projects={projects}
          defaultProjectId={projectId !== 'all' ? projectId : (s.projectId ?? undefined)}
          onClose={() => setImporting(false)}
          onImported={(a) => {
            setImporting(false)
            arts.reload()
            setOpen(a)
          }}
        />
      )}
    </main>
  )
}
