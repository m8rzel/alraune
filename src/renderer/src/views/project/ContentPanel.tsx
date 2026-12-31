// Content panel like on claude.ai: artifacts, attachments and changes of a thread open as tabs to the right of the
// conversation instead of as a dialog. Header with tab pills (icon, title, ×), on the right "Expand" and "Hide panel".
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'
import { ExternalLink, FileText, GitCompare, History, LayoutTemplate, Maximize2, Minimize2, MoreHorizontal, PanelRightClose, Paperclip, RotateCw, Smartphone, X } from 'lucide-react'
import type { HubArtifact } from '@shared/api/hub'
import { AttachmentContent } from '../../components/Attachments'
import { ErrorBoundary } from '../../components/ErrorBoundary'
import { SimulatorPane } from '../../components/simulator/SimulatorPane'
import { ArtifactDetail } from '../../components/hub/ArtifactDetail'
import { useModelSizes } from '../../components/hub/useModelSizes'
import { PeerArtifactFrame, artifactFileView } from '../../components/ArtifactPreview'
import { DesignViewer } from '../../components/hub/DesignViewer'
import { CurrentMarkdown } from '../../components/hub/DocPins'
import { IconButton, Spinner } from '../../components/ui'
import { friendlyError, invoke } from '../../lib/api'
import { KIND_TINT } from '../../lib/artifacts'
import { closeContent, moveContent, retitleContent, selectContent, setContentExpanded, setContentHidden, useContent, type ContentTab } from '../../lib/contentTabs'
import { noteOpened } from '../../components/library/prefs'
import { typeOf } from '../../lib/library'
import { cx } from '../../lib/format'
import { toast } from '../../lib/toast'
import { useProjectData } from './ProjectData'
import { ThreadChanges } from './ThreadChanges'
import { HeaderLead } from '../../components/HeaderLead'
import { MenuButton, type MenuEntry } from '../../components/Menu'
import { useArtifactMenu } from '../../components/hub/artifactMenu'
import { useStore } from '../../lib/store'
import { getLocale, t, tn } from '@shared/i18n'

const TAB_DRAG_TYPE = 'application/x-leitstand-tab'

function tabIcon(t: ContentTab): ReactNode {
  if (t.kind === 'attachment') return <Paperclip size={13} />
  if (t.kind === 'changes') return <GitCompare size={13} />
  if (t.kind === 'simulator') return <Smartphone size={13} />
  return <LayoutTemplate size={13} />
}

/** Artifact on another computer: to look at and use; versions, comments and editing over there */
function PeerArtifactContent({ scope, tabId, title, artifactId }: { scope: string; tabId: string; title: string; artifactId: string }) {
  const { project, artifacts, artifactsLoaded } = useProjectData()
  const a = artifacts.find((x) => x.id === artifactId)
  const [nonce, setNonce] = useState(0)
  useEffect(() => {
    if (a && a.title !== title) retitleContent(scope, tabId, a.title)
  }, [a?.title, title, scope, tabId]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!a) return <div className="m-auto text-[13px] text-muted">{artifactsLoaded ? t('This artifact no longer exists.') : <Spinner />}</div>
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-9 flex-none items-center gap-1 border-b border-line-soft px-3">
        <span className="mr-1 whitespace-nowrap text-[12px] text-faint">
          {KIND_TINT[a.kind].label} · v{a.version}
        </span>
        <button type="button" className="flex h-7 items-center gap-1.5 rounded-md px-2 text-[12.5px] text-muted hover:bg-hover hover:text-ink" onClick={() => setNonce((n) => n + 1)}>
          <RotateCw size={13} /> {t('Reload')}
        </button>
        <span className="ml-auto min-w-0 truncate text-[12px] text-faint">{t('Editing and versions on {device}', { device: project.device?.name ?? '' })}</span>
      </div>
      <PeerArtifactFrame key={`${a.version}#${nonce}`} artifact={a} />
    </div>
  )
}

function ArtifactContent({ scope, tabId, title, artifactId, board }: { scope: string; tabId: string; title: string; artifactId: string; board?: { id: string; n: number } }) {
  const { project, artifacts, artifactsLoaded } = useProjectData()
  const a = artifacts.find((x) => x.id === artifactId)
  // The sidebar's "Recent items" and the library's sorting also know about opens from the panel
  useEffect(() => {
    if (!a) return
    const note = (isModel: boolean) => noteOpened({ key: a.id, title: a.title, projectId: project.id, type: typeOf({ kind: a.kind, fileName: null, path: a.path, docId: undefined, isModel }) })
    if (a.kind !== 'html') return note(false)
    invoke('hub.artifacts.card', a.id)
      .then((card) => note(!!card?.isModel))
      .catch(() => note(false))
  }, [a?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  // Renamed → update the tab title
  useEffect(() => {
    if (a && a.title !== title) retitleContent(scope, tabId, a.title)
  }, [a?.title, title, scope, tabId]) // eslint-disable-line react-hooks/exhaustive-deps
  const [url, setUrl] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)
  const [detail, setDetail] = useState<HubArtifact | null>(null)
  // Design (multiple boards): own view with page list instead of the overview page
  const [design, setDesign] = useState<boolean | null>(null)
  // 3D model: a page that runs as it is, without the editing surface
  const [model, setModel] = useState(false)
  const modelFrame = useRef<HTMLIFrameElement>(null)
  useModelSizes(modelFrame, a?.id, model)
  // Only re-detect for a different artifact (spinner); a new version (e.g. edited together) keeps the
  // view in place so selection, zoom and scroll stay – it is still checked (a draft can become a design)
  const designFor = useRef<string | null>(null)
  useEffect(() => {
    if (!a || a.kind !== 'html') return setDesign(false)
    if (designFor.current !== a.id) setDesign(null)
    designFor.current = a.id
    let live = true
    void Promise.all([invoke('hub.design.get', a.id).catch(() => null), invoke('hub.artifacts.card', a.id).catch(() => null)]).then(([v, card]) => {
      if (!live) return
      setModel(!!card?.isModel)
      setDesign(v !== null && !card?.isModel)
    })
    return () => {
      live = false
    }
  }, [a?.id, a?.version, a?.kind]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!a) return
    setErr(null)
    if (a.kind === 'link') return setUrl(a.path)
    invoke('artifacts.url', a.id)
      .then(setUrl)
      .catch((e) => setErr(friendlyError(e)))
    // new version → reload
  }, [a?.id, a?.version, a?.kind, a?.path]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!a) return <div className="m-auto text-[13px] text-muted">{artifactsLoaded ? t('This artifact no longer exists.') : <Spinner />}</div>
  const openDetail = async () => {
    const list = await invoke('hub.artifacts.list', project.id).catch(() => [] as HubArtifact[])
    const h = list.find((x) => x.id === a.id)
    if (h) setDetail(h)
    else toast.error(t('This artifact has no versions or comments.'))
  }
  const btn = 'flex h-7 min-w-0 items-center gap-1.5 truncate rounded-md px-2 text-[12.5px] text-muted hover:bg-hover hover:text-ink'
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-9 flex-none items-center gap-1 border-b border-line-soft px-3">
        <span className="mr-1 whitespace-nowrap text-[12px] text-faint">
          {model ? t('3D model') : KIND_TINT[a.kind].label} · v{a.version}
        </span>
        <button type="button" className={btn} onClick={() => void openDetail()}>
          <History size={13} /> {t('Versions and comments')}
        </button>
        <button type="button" className={btn} onClick={() => setNonce((n) => n + 1)}>
          <RotateCw size={13} /> {t('Reload')}
        </button>
        <PanelArtifactMenu artifact={{ ...a, isModel: model }} version={a.version} onGone={() => closeContent(scope, tabId)} />
      </div>
      {err && <div className="m-auto text-[13px] text-muted">{err}</div>}
      {!err && !url && (
        <div className="m-auto">
          <Spinner />
        </div>
      )}
      {url && a.kind === 'link' && (
        <a href={url} target="_blank" rel="noreferrer" className="m-auto flex items-center gap-2 text-[14px] underline">
          <ExternalLink size={14} /> {url}
        </a>
      )}
      {/* Sandboxed: own scheme, without allow-same-origin */}
      {/* Design or old HTML draft: one and the same surface – the first change converts a draft without ending the editing */}
      {url && a.kind === 'html' && design !== null && !model && <DesignViewer key={nonce} artifactId={a.id} version={a.version} hasThread={!!a.threadId} showBoard={design ? board : undefined} asDraft={!design} />}
      {url && a.kind === 'html' && design === false && model && (
        <iframe ref={modelFrame} key={`${a.version}#${nonce}`} title={a.title} src={`${url}?v=${a.version}#lang=${getLocale()}`} sandbox="allow-scripts" className="min-h-0 w-full flex-1 border-0 bg-white" />
      )}
      {/* Markdown rendered like in the chat (with comment pins) instead of the preview page in the iframe */}
      {url && a.kind === 'markdown' && <CurrentMarkdown key={`${a.id}#${nonce}`} artifact={a} />}
      {url && a.kind !== 'link' && a.kind !== 'html' && a.kind !== 'markdown' && design === false && <Fragment key={nonce}>{artifactFileView(a) ?? <iframe title={a.title} src={url} sandbox="allow-scripts" className="min-h-0 w-full flex-1 border-0 bg-white" />}</Fragment>}
      {detail && <ArtifactDetail artifact={detail} onClose={() => setDetail(null)} onChanged={() => setNonce((n) => n + 1)} />}
    </div>
  )
}

/** "···" in the content panel: the same entries as the artifact page's title menu (artifactMenu.tsx) */
function PanelArtifactMenu({ artifact, version, onGone }: { artifact: Parameters<typeof useArtifactMenu>[0]; version: number; onGone: () => void }) {
  const s = useStore()
  const menu = useArtifactMenu(artifact, { version, onMoved: onGone, onDeleted: onGone })
  const items: MenuEntry[] = [{ label: t('Open as page'), icon: <Maximize2 size={14} />, onSelect: () => s.openArtifact(artifact.id) }, ...menu.entries]
  return (
    <>
      <MenuButton items={items} label={t('Menu for {title}', { title: artifact.title })} width={260} placement="bottom-end" className="ml-auto flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-ink">
        <MoreHorizontal size={15} />
      </MenuButton>
      {menu.dialogs}
    </>
  )
}

function ChangesContent({ threadId }: { threadId: string }) {
  const { threads } = useProjectData()
  const th = threads.find((x) => x.id === threadId)
  if (!th) return <div className="m-auto text-[13px] text-muted">{t('Thread not found.')}</div>
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <ThreadChanges thread={th} />
    </div>
  )
}

export function ContentPanel({ scope, chatHidden, onShowChat }: { scope: string; chatHidden: boolean; onShowChat: () => void }) {
  const { project } = useProjectData()
  const st = useContent(scope)
  const ref = useRef<HTMLElement>(null)
  // Reorder tabs by dragging (insertion marker on the left or after the last tab)
  const [dragId, setDragId] = useState<string | null>(null)
  const [dropAt, setDropAt] = useState<number | null>(null)
  const active = st.tabs.find((t) => t.id === st.active) ?? st.tabs[0]
  // Esc closes the active tab as long as focus is in the panel (not in a dialog above it)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || !active) return
      if ((e.target as HTMLElement | null)?.closest('[role="dialog"]')) return
      e.preventDefault()
      closeContent(scope, active.id)
    }
    el.addEventListener('keydown', onKey)
    return () => el.removeEventListener('keydown', onKey)
  }, [scope, active])
  if (!active) return null
  return (
    <section ref={ref} aria-label={t('Content')} className="flex min-w-0 flex-1 flex-col border-l border-line bg-surface">
      <div className="drag flex h-12 flex-none items-center gap-1 border-b border-line-soft px-2">
        {chatHidden && <HeaderLead />}
        {chatHidden && (
          <button type="button" onClick={onShowChat} className="mr-1 flex h-7 items-center gap-1.5 rounded-md px-2 text-[12.5px] text-muted hover:bg-hover hover:text-ink">
            <PanelRightClose size={14} className="rotate-180" /> {t('Show chat')}
          </button>
        )}
        <div role="tablist" aria-label={t('Open content')} className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {st.tabs.map((tab, i) => {
            const on = tab.id === active.id
            return (
              <div
                key={tab.id}
                role="tab"
                aria-selected={on}
                tabIndex={0}
                title={tab.title}
                draggable
                data-dragging={dragId === tab.id || undefined}
                onDragStart={(e) => {
                  e.dataTransfer.effectAllowed = 'move'
                  e.dataTransfer.setData(TAB_DRAG_TYPE, tab.id)
                  setDragId(tab.id)
                }}
                onDragEnd={() => {
                  setDragId(null)
                  setDropAt(null)
                }}
                onDragOver={(e) => {
                  if (!dragId) return
                  e.preventDefault()
                  const r = e.currentTarget.getBoundingClientRect()
                  setDropAt(e.clientX < r.left + r.width / 2 ? i : i + 1)
                }}
                onDrop={(e) => {
                  const id = e.dataTransfer.getData(TAB_DRAG_TYPE)
                  if (!id || dropAt === null) return
                  e.preventDefault()
                  const from = st.tabs.findIndex((x) => x.id === id)
                  moveContent(scope, id, from >= 0 && from < dropAt ? dropAt - 1 : dropAt)
                  setDragId(null)
                  setDropAt(null)
                }}
                onClick={() => selectContent(scope, tab.id)}
                onKeyDown={(e) => e.key === 'Enter' && selectContent(scope, tab.id)}
                onAuxClick={(e) => e.button === 1 && closeContent(scope, tab.id)}
                className={cx(
                  'no-drag group/tab relative flex h-8 max-w-[220px] min-w-0 flex-none items-center gap-1.5 rounded-lg pr-1 pl-2.5 text-[13px] data-[dragging]:opacity-40',
                  on ? 'bg-active text-ink' : 'text-muted hover:bg-hover hover:text-ink',
                  dragId && dropAt === i && 'before:absolute before:top-1 before:bottom-1 before:-left-[3px] before:w-[2px] before:rounded before:bg-accent',
                  dragId && dropAt === i + 1 && i === st.tabs.length - 1 && 'after:absolute after:top-1 after:-right-[3px] after:bottom-1 after:w-[2px] after:rounded after:bg-accent'
                )}
              >
                <span className="flex-none">{tabIcon(tab)}</span>
                <span className="min-w-0 truncate">{tab.title}</span>
                <button
                  type="button"
                  aria-label={t('Close {title}', { title: tab.title })}
                  onClick={(e) => {
                    e.stopPropagation()
                    closeContent(scope, tab.id)
                  }}
                  className={cx('flex h-5 w-5 flex-none items-center justify-center rounded text-muted hover:bg-hover hover:text-ink', on ? 'opacity-100' : 'opacity-0 group-hover/tab:opacity-100 focus:opacity-100')}
                >
                  <X size={12} />
                </button>
              </div>
            )
          })}
        </div>
        <span className="flex flex-none items-center gap-0.5">
          <IconButton label={st.expanded ? t('Shrink') : t('Expand')} className="h-7 w-7 text-muted" onClick={() => setContentExpanded(scope, !st.expanded)}>
            {st.expanded ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </IconButton>
          <IconButton label={t('Hide panel')} className="h-7 w-7 text-muted" onClick={() => setContentHidden(scope, true)}>
            <PanelRightClose size={16} />
          </IconButton>
        </span>
      </div>
      <ErrorBoundary label={t('The content')}>
        {active.kind === 'artifact' && project.device ? (
          <PeerArtifactContent key={active.id} scope={scope} tabId={active.id} title={active.title} artifactId={active.artifactId} />
        ) : active.kind === 'artifact' ? (
          <ArtifactContent key={active.id} scope={scope} tabId={active.id} title={active.title} artifactId={active.artifactId} board={active.boardId ? { id: active.boardId, n: active.boardNonce ?? 0 } : undefined} />
        ) : active.kind === 'attachment' ? (
          <AttachmentContent key={active.id} a={active.attachment} />
        ) : active.kind === 'simulator' ? (
          <SimulatorPane key={active.id} threadId={active.threadId} />
        ) : (
          <ChangesContent key={active.id} threadId={active.threadId} />
        )}
      </ErrorBoundary>
    </section>
  )
}

/** Button in the header to show a hidden panel with open tabs again. */
export function ShowContentButton({ scope }: { scope: string }) {
  const st = useContent(scope)
  if (!st.tabs.length || !st.hidden) return null
  return (
    <button type="button" onClick={() => setContentHidden(scope, false)} className="no-drag flex h-7 items-center gap-1.5 rounded-md px-2 text-[12.5px] text-muted hover:bg-hover hover:text-ink">
      <FileText size={13} /> {tn(st.tabs.length, '{count} item', '{count} items', undefined, 'content')}
    </button>
  )
}
