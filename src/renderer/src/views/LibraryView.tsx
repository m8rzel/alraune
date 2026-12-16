import { useMemo, useState } from 'react'
import { Search } from 'lucide-react'
import { HARNESS_LABELS } from '@shared/types'
import { ArtifactPreview, ArtifactThumb } from '../components/ArtifactPreview'
import { HeaderLead } from '../components/HeaderLead'
import { Empty, Spinner } from '../components/ui'
import { useAllArtifacts, KIND_TINT, type ArtifactRow } from '../lib/artifacts'
import { useStore } from '../lib/store'
import { agoShort, cx } from '../lib/format'

function sourceOf(a: ArtifactRow): string {
  return a.thread ? (HARNESS_LABELS[a.thread.harness] ?? a.thread.harness) : 'Importiert'
}

export function LibraryView() {
  const s = useStore()
  const { rows, loaded, missing } = useAllArtifacts(s.projects)
  const [src, setSrc] = useState('Alle')
  const [q, setQ] = useState('')
  const [preview, setPreview] = useState<ArtifactRow | null>(null)
  const sources = useMemo(() => ['Alle', ...new Set(rows.map(sourceOf))], [rows])
  const list = rows.filter((a) => (src === 'Alle' || sourceOf(a) === src) && (!q.trim() || a.title.toLowerCase().includes(q.trim().toLowerCase())))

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
          </div>
          <div className="flex flex-wrap items-center gap-[18px] border-b border-[#F0EEEA]">
            <span className="border-b-2 border-ink pb-2.5 text-[14px] font-medium">Artefakte</span>
            <span className="ml-auto pb-2 text-[13px] text-muted">{rows.length} insgesamt</span>
          </div>
          <div role="group" aria-label="Quelle" className="flex flex-wrap gap-1.5">
            {sources.map((x) => (
              <button
                key={x}
                onClick={() => setSrc(x)}
                className={cx('h-[30px] rounded-full border px-3 text-xs font-medium transition-colors', x === src ? 'border-ink bg-ink text-white' : 'border-[#E3E1DB] bg-white text-[#33322F] hover:bg-[#F7F6F3]')}
              >
                {x}
              </button>
            ))}
          </div>
          {!loaded && s.projects.length > 0 && (
            <div className="flex justify-center py-10">
              <Spinner />
            </div>
          )}
          {(loaded || s.projects.length === 0) && list.length === 0 && (
            <Empty title={missing ? 'Artefakte sind noch nicht verfügbar' : 'Noch keine Artefakte'}>Bitte in einem Thread um eine HTML-Seite, ein Dokument oder einen Entwurf. Alle Ergebnisse aus allen Projekten landen hier.</Empty>
          )}
          <div className="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-[18px]">
            {list.map((a) => (
              <button key={a.id} onClick={() => setPreview(a)} className="group flex flex-col gap-1.5 text-left">
                <div className="relative overflow-hidden rounded-xl transition-shadow group-hover:shadow-[0_6px_18px_rgba(0,0,0,0.07)]">
                  <ArtifactThumb kind={a.kind} height={150} />
                  <span className="absolute top-2.5 left-2.5 rounded-md bg-white px-[7px] py-0.5 text-[11px] font-medium text-[#33322F] shadow-[0_1px_2px_rgba(0,0,0,0.08)]">{sourceOf(a)}</span>
                </div>
                <span className="truncate px-1 text-[14px] font-medium">{a.title}</span>
                <span className="px-1 text-xs text-muted">
                  {KIND_TINT[a.kind].label} · {agoShort(a.createdAt)} · {a.project?.name}
                </span>
              </button>
            ))}
          </div>
        </div>
      </div>
      {preview && <ArtifactPreview artifact={preview} onClose={() => setPreview(null)} />}
    </main>
  )
}
