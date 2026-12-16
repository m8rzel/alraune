import { Pin, Plus } from 'lucide-react'
import { HeaderLead } from '../components/HeaderLead'
import { Button, Empty, ProjectIcon } from '../components/ui'
import { useStore } from '../lib/store'
import { relTime } from '../lib/format'

export function ProjectsView() {
  const s = useStore()
  const list = [...s.projects].sort((a, b) => Number(a.archived) - Number(b.archived) || b.updatedAt.localeCompare(a.updatedAt))
  return (
    <main className="flex min-w-0 flex-1 flex-col">
      <div className="drag flex h-12 flex-none items-center px-4">
        <HeaderLead />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-[880px] flex-col gap-[22px] px-8 pt-2 pb-10">
          <div className="flex items-center gap-3">
            <h1 className="m-0 font-serif text-[30px] font-normal">Projekte</h1>
            <Button variant="primary" className="ml-auto" onClick={() => s.setDialog({ kind: 'newProject' })}>
              <Plus size={14} /> Neues Projekt
            </Button>
          </div>
          {s.projectsMissing && <Empty title="Projekte sind noch nicht verfügbar" />}
          {!s.projectsMissing && list.length === 0 && <Empty title="Noch keine Projekte">Ein Projekt ist ein Ziel oder Repo mit eigenem Chat, Memory, Zielbild und Threads.</Empty>}
          <div className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-3">
            {list.map((p) => (
              <button key={p.id} onClick={() => s.openProject(p.id)} className={`flex flex-col gap-2.5 rounded-xl border border-line p-4 text-left transition-[border,box-shadow] hover:border-[#DEDBD4] hover:shadow-[0_4px_14px_rgba(0,0,0,0.05)] ${p.archived ? 'opacity-55' : ''}`}>
                <span className="flex items-center gap-2.5">
                  <ProjectIcon name={p.name} color={p.color} size={28} />
                  <span className="min-w-0 flex-1 truncate text-[15px] font-medium">{p.name}</span>
                  {p.pinned && <Pin size={13} className="text-faint" />}
                </span>
                <span className="truncate font-mono text-xs text-muted">{p.path.replace(/^\/Users\/[^/]+/, '~')}</span>
                <span className="text-xs text-faint">
                  {p.lockedByDevice ? `Läuft auf ${p.lockedByDevice}` : p.archived ? 'Archiviert' : `Bearbeitet ${relTime(p.updatedAt) === 'jetzt' ? 'gerade eben' : 'vor ' + relTime(p.updatedAt)}`}
                </span>
              </button>
            ))}
          </div>
        </div>
      </div>
    </main>
  )
}
