// The project's artifacts as a list in the Context tab: rows for the overview and the page "All files › Artifacts".
import { useState } from 'react'
import { ChevronRight, ListFilter, MoreHorizontal, Plus, Search, X } from 'lucide-react'
import { HARNESS_LABELS, type Artifact } from '@shared/types'
import { ArtifactThumbnail } from '../../components/hub/ArtifactThumbnail'
import { ImportDialog, type ImportMode } from '../../components/hub/ImportDialog'
import { useArtifactMenu } from '../../components/hub/artifactMenu'
import { useOpened } from '../../components/library/prefs'
import { HarnessLogo } from '../../components/HarnessLogo'
import { MenuButton, type MenuEntry } from '../../components/Menu'
import { Empty, IconButton, Spinner } from '../../components/ui'
import { KIND_TINT } from '../../lib/artifacts'
import { agoShort } from '../../lib/format'
import { isNewArtifact, listArtifacts, type ArtifactSort } from '../../lib/projectArtifacts'
import { useStore } from '../../lib/store'
import { useProjectData } from './ProjectData'
import { t } from '@shared/i18n'

function ArtifactRow({ artifact: a, fresh, onOpen }: { artifact: Artifact; fresh: boolean; onOpen: () => void }) {
  const { threads } = useProjectData()
  const th = threads.find((x) => x.id === a.threadId)
  const menu = useArtifactMenu(a, { version: a.version })
  return (
    <div className="group relative flex items-center border-b border-line-soft">
      <button type="button" onClick={onOpen} title={a.title} className="-mx-2 flex min-w-0 flex-1 items-center gap-3 rounded-lg py-2.5 pr-11 pl-2 text-left transition-colors group-hover:bg-hover">
        <ArtifactThumbnail id={a.id} version={a.version} kind={a.kind} className="h-[38px] w-[34px] flex-none rounded-md [&_svg]:size-4" />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-[14px] font-medium text-ink">{a.title}</span>
            {fresh && <span className="flex-none rounded-[5px] bg-info px-1.5 text-[11px] font-medium text-white">{t('New')}</span>}
          </span>
          <span className="flex items-center gap-1 text-xs text-muted">
            <span>{KIND_TINT[a.kind].label} ·</span>
            {th && <HarnessLogo harness={th.harness} size={14} plain />}
            {th ? HARNESS_LABELS[th.harness] : t('imported')}
          </span>
        </span>
        <span className="flex-none text-[13px] text-muted">{agoShort(a.createdAt)}</span>
      </button>
      <MenuButton
        items={menu.entries}
        label={t('Menu for {title}', { title: a.title })}
        width={260}
        placement="bottom-end"
        className="absolute right-0 flex h-7 w-7 items-center justify-center rounded-md text-muted opacity-0 group-hover:opacity-100 hover:text-ink focus-visible:opacity-100 aria-expanded:opacity-100"
      >
        <MoreHorizontal size={15} />
      </MenuButton>
      {menu.dialogs}
    </div>
  )
}

export function ArtifactRows({ artifacts, onOpen }: { artifacts: Artifact[]; onOpen: (a: Artifact) => void }) {
  const [opened] = useOpened()
  return (
    <div className="flex flex-col">
      {artifacts.map((a) => (
        <ArtifactRow key={a.id} artifact={a} fresh={isNewArtifact(a, opened)} onOpen={() => onOpen(a)} />
      ))}
    </div>
  )
}

/** Page "All files › Artifacts": every artifact of this project (and only of this one). */
export function ArtifactListPage({ onOpen }: { onOpen: (a: Artifact) => void }) {
  const s = useStore()
  const { project, artifacts, artifactsLoaded, reloadArtifacts } = useProjectData()
  const [q, setQ] = useState<string | null>(null)
  const [sort, setSort] = useState<ArtifactSort>('newest')
  const [kind, setKind] = useState<Artifact['kind'] | null>(null)
  const [importMode, setImportMode] = useState<ImportMode | null>(null)
  const list = listArtifacts(artifacts, { q: q ?? '', sort, kind })
  const kinds = [...new Set(artifacts.map((a) => a.kind))]
  const sortItem = (id: ArtifactSort, label: string): MenuEntry => ({ id, label, checked: sort === id, onSelect: () => setSort(id) })
  const filterItems: MenuEntry[] = [
    { kind: 'label', label: t('Sort by') },
    sortItem('newest', t('Newest first')),
    sortItem('oldest', t('Oldest first')),
    sortItem('title', t('Title A–Z')),
    ...(kinds.length > 1
      ? ([
          { kind: 'separator' },
          { id: 'all', label: t('All types'), checked: !kind, onSelect: () => setKind(null) },
          ...kinds.map((k): MenuEntry => ({ id: `kind:${k}`, label: KIND_TINT[k].label, checked: kind === k, onSelect: () => setKind(k) }))
        ] as MenuEntry[])
      : [])
  ]
  const tool = 'flex h-7 w-7 items-center justify-center rounded-md hover:bg-hover hover:text-ink'
  return (
    <>
      <div className="flex h-11 flex-none items-center gap-1 border-b border-line-soft px-4 text-[14px]">
        <button type="button" onClick={() => s.setRightTab('context')} className="flex-none text-muted hover:text-ink">
          {t('All files')}
        </button>
        <ChevronRight size={14} className="flex-none text-faint" />
        <span aria-current="page" className="min-w-0 truncate font-medium">
          {t('Artifacts')}
        </span>
        <span className="ml-auto flex flex-none items-center gap-0.5">
          <MenuButton
            label={t('Add artifact')}
            placement="bottom-end"
            className={`${tool} text-muted`}
            items={[
              { label: t('Import HTML'), onSelect: () => setImportMode('html') },
              { label: t('Import file'), onSelect: () => setImportMode('file') },
              { label: t('Save link'), onSelect: () => setImportMode('link') }
            ]}
          >
            <Plus size={16} />
          </MenuButton>
          <IconButton label={t('Search')} className="h-7 w-7 text-muted" onClick={() => setQ((v) => (v === null ? '' : null))}>
            <Search size={15} />
          </IconButton>
          <MenuButton label={t('Sort and filter')} placement="bottom-end" className={`${tool} ${kind || sort !== 'newest' ? 'text-accent' : 'text-muted'}`} items={filterItems}>
            <ListFilter size={16} />
          </MenuButton>
        </span>
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-2">
        {q !== null && (
          <label className="mb-1 flex h-[34px] flex-none items-center gap-2 rounded-[9px] border border-line px-2.5 text-[13px] text-faint">
            <Search size={14} />
            <input
              autoFocus
              aria-label={t('Search artifacts')}
              placeholder={t('Search artifacts')}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Escape') return
                // Only closes the search, not the whole tab
                e.preventDefault()
                e.stopPropagation()
                setQ(null)
              }}
              className="min-w-0 flex-1 border-0 bg-transparent text-ink outline-none placeholder:text-faint"
            />
            <button type="button" aria-label={t('Close search')} onClick={() => setQ(null)} className="hover:text-ink">
              <X size={13} />
            </button>
          </label>
        )}
        {list.length > 0 ? (
          <ArtifactRows artifacts={list} onOpen={onOpen} />
        ) : !artifactsLoaded ? (
          <div className="m-auto">
            <Spinner />
          </div>
        ) : artifacts.length > 0 ? (
          <Empty title={t('Nothing found')}>{t('No artifact in this project matches.')}</Empty>
        ) : (
          <Empty title={t('No files yet')}>{t('Artifacts from the threads end up here.')}</Empty>
        )}
      </div>
      {importMode && (
        <ImportDialog
          projects={[project]}
          initialMode={importMode}
          defaultProjectId={project.id}
          onClose={() => setImportMode(null)}
          onImported={(a) => {
            setImportMode(null)
            reloadArtifacts()
            onOpen(a)
          }}
        />
      )}
    </>
  )
}
