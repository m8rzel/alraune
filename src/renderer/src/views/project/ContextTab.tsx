import { useState } from 'react'
import { ResultFilesBlock } from '../../components/ResultFiles'
import { FolderOpen, Plus, Settings2, X } from 'lucide-react'
import type { Artifact, MemoryDoc } from '@shared/types'
import { HARNESS_LABELS } from '@shared/types'
import { ArtifactPreview } from '../../components/ArtifactPreview'
import { useOpenContent } from '../../lib/contentTabs'
import { MemoryEditor } from '../../components/MemoryEditor'
import { Button, Empty, textareaCls } from '../../components/ui'
import { act, useApi } from '../../lib/api'
import { KIND_TINT } from '../../lib/artifacts'
import { useStore } from '../../lib/store'
import { agoShort } from '../../lib/format'
import { toast } from '../../lib/toast'
import { useProjectData } from './ProjectData'
import { HarnessLogo } from '../../components/HarnessLogo'
import { PinnedFilesSection } from './ContextExtras'
import { t, tn } from '@shared/i18n'

const HINT_KEY = 'leitstand.hint.files'

export function ContextTab() {
  const s = useStore()
  const { project, artifacts, threads } = useProjectData()
  const memory = useApi('memory.list', [project.id], (e) => e.type === 'memory.updated' && (e.projectId === project.id || e.projectId === null))
  const [editInstr, setEditInstr] = useState<string | null>(null)
  const [openDoc, setOpenDoc] = useState<MemoryDoc | null>(null)
  const [newDoc, setNewDoc] = useState<string | null>(null)
  const [preview, setPreviewDialog] = useState<Artifact | null>(null)
  const openContent = useOpenContent()
  // In a project as a tab in the content panel, otherwise as a dialog
  const setPreview = (a: Artifact) => openContent({ kind: 'artifact', artifactId: a.id, title: a.title }) || setPreviewDialog(a)
  const [hint, setHint] = useState(() => localStorage.getItem(HINT_KEY) !== '0')

  const docs = memory.data ?? []
  const goal = docs.find((d) => d.kind === 'goal' && d.projectId === project.id)
  const memDocs = docs.filter((d) => d.kind !== 'goal' && d.kind !== 'instructions')
  const goalLines = goal?.content.split('\n').filter((l) => /^\s*[-*]\s+\[[ xX]\]/.test(l)) ?? []
  const goalDone = goalLines.filter((l) => /\[[xX]\]/.test(l)).length
  const goalSummary = goal?.content
    .split('\n')
    .map((l) => l.replace(/^#+\s*/, '').trim())
    .find((l) => l && !/^[-*]\s+\[/.test(l) && l !== goal.title)

  const saveInstr = async () => {
    if (editInstr === null) return
    const res = await act('projects.update', project.id, { instructions: editInstr })
    if (res) {
      setEditInstr(null)
      s.reloadProjects()
      toast.success(t('Instructions saved'))
    }
  }
  const openGoal = async () => {
    if (goal) return setOpenDoc(goal)
    const d = await act('memory.create', project.id, t('Target picture'), 'goal')
    if (d) {
      memory.reload()
      setOpenDoc(d)
    }
  }
  const createDoc = async () => {
    if (!newDoc?.trim()) return setNewDoc(null)
    const d = await act('memory.create', project.id, newDoc.trim(), 'memory')
    setNewDoc(null)
    if (d) {
      memory.reload()
      setOpenDoc(d)
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col animate-fade-in">
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-3.5">
        <div className="text-[14px] font-medium">{t('All files')}</div>
        <div className="grid grid-cols-2 gap-2.5">
          {editInstr === null ? (
            <button onClick={() => setEditInstr(project.instructions)} className="flex flex-col gap-1 rounded-xl border border-line p-3.5 text-left shadow-[0_1px_2px_rgba(0,0,0,0.03)] transition-colors hover:border-[#DEDBD4]">
              <span className="text-[14px] font-medium">{t('Instructions')}</span>
              <span className="line-clamp-3 text-[13px] leading-normal text-muted">{project.instructions.trim() || t('None yet. Tell the coordinator how to work, e.g. “Emails only after approval”.')}</span>
            </button>
          ) : (
            <div className="col-span-2 flex flex-col gap-2 rounded-xl border border-[#DEDBD4] p-3">
              <span className="text-[14px] font-medium">{t('Instructions')}</span>
              <textarea
                autoFocus
                rows={6}
                className={textareaCls}
                value={editInstr}
                onChange={(e) => setEditInstr(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.stopPropagation()
                    setEditInstr(null)
                  }
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void saveInstr()
                }}
                placeholder={t('Reply in English. Emails only after approval. Always a PR for code.')}
              />
              <div className="flex justify-end gap-2">
                <Button size="sm" variant="ghost" onClick={() => setEditInstr(null)}>
                  {t('Cancel')}
                </Button>
                <Button size="sm" variant="primary" onClick={saveInstr}>
                  {t('Save')}
                </Button>
              </div>
            </div>
          )}
          <button onClick={openGoal} className="flex flex-col gap-1 rounded-xl border border-line bg-[#FCFBF9] p-3.5 text-left transition-colors hover:border-[#DEDBD4]">
            <span className="flex text-[14px] font-medium">
              {t('Target picture')}
              {goalLines.length > 0 && (
                <span className="ml-auto text-xs font-normal text-muted">
                  {t('{done} of {total}', { done: goalDone, total: goalLines.length })}
                </span>
              )}
            </span>
            <span className="line-clamp-3 text-[13px] leading-normal text-muted">{goalSummary ?? (goal ? t('Empty') : t('No target picture yet. Click to create one with milestones.'))}</span>
          </button>
        </div>

        <div className="flex flex-col gap-1.5">
          <div className="flex items-center text-[13px] text-muted">
            Memory · {tn(memDocs.length, '{count} document', '{count} documents')}
            <span className="ml-auto text-xs">{t('all harnesses read along')}</span>
          </div>
          {memory.missing && <span className="text-xs text-muted">{t('Memory is not available yet.')}</span>}
          <div className="flex flex-wrap gap-1.5">
            {memDocs.map((m) => (
              <button key={m.id} onClick={() => setOpenDoc(m)} className="flex items-center gap-1.5 rounded-lg border border-line px-2.5 py-1.5 text-[13px] transition-colors hover:border-[#DEDBD4] hover:bg-hover" title={m.projectId ? m.title : t('{title} (account-wide)', { title: m.title })}>
                <span className="font-mono text-xs">
                  {m.projectId ? '' : t('account/')}
                  {m.slug}.md
                </span>
                <span className="text-[11px] text-faint">{m.kind === 'routing' ? 'Routing' : agoShort(m.updatedAt)}</span>
              </button>
            ))}
            {newDoc === null ? (
              <button onClick={() => setNewDoc('')} className="flex items-center gap-1 rounded-lg border border-dashed border-[#D6D3CC] px-2.5 py-1.5 text-[13px] text-muted hover:text-ink">
                <Plus size={12} /> {t('Document')}
              </button>
            ) : (
              <form
                className="flex"
                onSubmit={(e) => {
                  e.preventDefault()
                  void createDoc()
                }}
              >
                <input autoFocus onBlur={createDoc} value={newDoc} onChange={(e) => setNewDoc(e.target.value)} placeholder={t('Title, e.g. Preferences')} className="h-[30px] w-[180px] rounded-lg border border-[#DEDBD4] px-2.5 text-[13px] outline-none" />
              </form>
            )}
          </div>
        </div>

        <PinnedFilesSection project={project} />

        <ProjectResultFiles projectId={project.id} root={project.path} />

        {artifacts.length > 0 ? (
          <table className="w-full border-separate border-spacing-0 text-[14px]">
            <thead>
              <tr>
                <th className="w-[74%] border-b border-line px-1 py-2 text-left text-[13px] font-normal text-muted">{t('Name')}</th>
                <th className="w-[26%] border-b border-line px-1 py-2 text-left text-[13px] font-normal text-muted">{t('Edited ↓')}</th>
              </tr>
            </thead>
            <tbody>
              {artifacts.map((a) => {
                const th = threads.find((t) => t.id === a.threadId)
                return (
                  <tr key={a.id} className="cursor-default hover:bg-hover" onClick={() => setPreview(a)}>
                    <td className="border-b border-[#F0EEEA] px-1 py-2.5">
                      <div className="flex items-center gap-2.5">
                        <span className="h-[30px] w-[30px] flex-none rounded-md border border-line" style={{ background: KIND_TINT[a.kind].tint }} />
                        <div className="flex min-w-0 flex-col gap-0.5">
                          <span className="truncate font-medium">{a.title}</span>
                          <span className="flex items-center gap-1 text-xs text-muted">
                            {KIND_TINT[a.kind].label} ·{th && <HarnessLogo harness={th.harness} size={14} plain />}
                            {th ? HARNESS_LABELS[th.harness] : t('imported')}
                          </span>
                        </div>
                      </div>
                    </td>
                    <td className="border-b border-[#F0EEEA] px-1 py-2.5 text-[13px] text-muted">{agoShort(a.createdAt)}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        ) : (
          !hint && <Empty title={t('No files yet')}>{t('Artifacts from the threads end up here.')}</Empty>
        )}

        {hint && (
          <div className="flex gap-3 rounded-xl border border-line p-3.5">
            <span className="flex flex-1 flex-col gap-[3px] text-[13px]">
              <b className="font-medium">{t('Every harness can create files')}</b>
              <span className="leading-normal text-muted">{t('Ask a thread for documents, artifacts or folders. They end up here, whether Claude Code, Codex or Gemini built them.')}</span>
            </span>
            <button
              aria-label={t('Close hint')}
              className="self-start text-faint hover:text-ink"
              onClick={() => {
                localStorage.setItem(HINT_KEY, '0')
                setHint(false)
              }}
            >
              <X size={14} />
            </button>
          </div>
        )}
      </div>
      <div className="flex items-center gap-2.5 border-t border-[#F0EEEA] px-4 py-2.5 text-[13px]">
        <FolderOpen size={14} className="flex-none text-muted" />
        <b className="flex-none font-medium">{t('Working folder')}</b>
        <span className="selectable min-w-0 truncate font-mono text-xs text-muted" title={project.path}>
          {project.path.replace(/^\/Users\/[^/]+/, '~')}
        </span>
        {/* Permissions, costs, memory, work location and routing are in the project settings */}
        <Button size="sm" variant="ghost" className="ml-auto flex-none" onClick={() => s.setDialog({ kind: 'projectSettings', projectId: project.id })}>
          <Settings2 size={13} /> {t('Project settings')}
        </Button>
      </div>
      {openDoc && <MemoryEditor doc={openDoc} onClose={() => setOpenDoc(null)} onSaved={() => memory.reload()} />}
      {preview && <ArtifactPreview artifact={preview} onClose={() => setPreviewDialog(null)} />}
    </div>
  )
}

/** Result files from the project's threads (images, PDFs, exports …); the files stay in the working folder */
function ProjectResultFiles({ projectId, root }: { projectId: string; root: string }) {
  const files = useApi('files.ofProject', [projectId], (e) => e.type === 'message.created' && e.projectId === projectId && e.message.kind === 'result_files')
  const list = files.data ?? []
  if (!list.length) return null
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center text-[13px] text-muted">
        {t('Files · {count}', { count: list.length })}
        <span className="ml-auto text-xs">{t('from the threads')}</span>
      </div>
      <ResultFilesBlock files={list} root={root} />
    </div>
  )
}
