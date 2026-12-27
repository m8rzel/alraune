// Side detail panel of a thread (like the extra content on the right on claude.ai): everything that isn't
// conversation – harness and routing, work location, costs, artifacts, terminal and changes. Open on demand.
import { FileDiff, FileText, FolderOpen, GitBranch, Globe, Monitor, TerminalSquare, X } from 'lucide-react'
import type { Artifact, Thread } from '@shared/types'
import type { ThreadCost } from '@shared/api/review'
import type { RoutingDecision } from '@shared/types'
import { HARNESS_LABELS, THREAD_STATUS_LABELS } from '@shared/types'
import { HarnessLogo } from '../../components/HarnessLogo'
import { CostGrid } from '../../components/review/cost'
import { Chip, IconButton } from '../../components/ui'
import { invoke } from '../../lib/api'
import { cx, relTime, STATUS_CHIP } from '../../lib/format'
import { toast } from '../../lib/toast'
import { t } from '@shared/i18n'

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2 border-b border-line-soft px-4 py-3.5 last:border-b-0">
      <h3 className="m-0 text-[11.5px] font-medium tracking-wide text-muted uppercase">{title}</h3>
      {children}
    </section>
  )
}

export function ThreadDetails({
  thread: th,
  inbox,
  routing,
  cost,
  plan,
  artifacts,
  device,
  elsewhere,
  lockedBy,
  usesBrowser,
  usesApps,
  view,
  onView,
  onPreview,
  onClose,
  overlay
}: {
  thread: Thread
  inbox: boolean
  routing: RoutingDecision | null | undefined
  cost: ThreadCost | undefined
  plan: string | null | undefined
  artifacts: Artifact[]
  device: string
  /** Runs on another computer: no Finder and no terminal here */
  elsewhere?: boolean
  lockedBy: string | null | undefined
  usesBrowser: boolean
  usesApps: boolean
  view: 'log' | 'terminal' | 'changes'
  onView: (v: 'log' | 'terminal' | 'changes') => void
  onPreview: (a: Artifact) => void
  onClose: () => void
  /** Over the history instead of next to it (narrow side panel in a project) */
  overlay?: boolean
}) {
  const chip = STATUS_CHIP[th.status]
  const reveal = () => th.worktreePath && void invoke('ui.revealPath', th.worktreePath).then((ok) => !ok && toast.error(t('Folder not found')))
  const views: ['terminal' | 'changes', string, React.ReactNode][] = [
    ...(elsewhere ? [] : ([['terminal', 'Terminal', <TerminalSquare key="t" size={14} />]] as ['terminal', string, React.ReactNode][])),
    ...(inbox ? [] : ([['changes', 'Changes', <FileDiff key="c" size={14} />]] as ['changes', string, React.ReactNode][]))
  ]
  return (
    <aside aria-label={t('Thread details')} className={cx('flex w-[300px] flex-none flex-col overflow-y-auto border-l border-line-soft bg-surface', overlay && 'absolute inset-y-0 right-0 z-20 shadow-xl')}>
      <div className="flex items-center justify-between px-4 pt-3 pb-1">
        <span className="text-[13px] font-medium">{t('Details')}</span>
        <IconButton label={t('Close details')} className="h-7 w-7" onClick={onClose}>
          <X size={15} />
        </IconButton>
      </div>
      <Section title="Harness">
        <div className="flex items-center gap-2 text-[13.5px]">
          <HarnessLogo harness={th.harness} size={18} />
          <span>{HARNESS_LABELS[th.harness] ?? th.harness}</span>
          {th.model && <span className="text-muted">· {th.model}</span>}
        </div>
        {routing?.reason && (
          <p className="m-0 text-[12.5px] leading-[1.5] text-muted">
            {routing.reason}
            {routing.fallbackUsed ? ` · ${t('fallback used')}` : ''}
          </p>
        )}
        {!inbox && (
          <div className="flex items-center gap-2 text-[12.5px] text-muted">
            {t('Status')}
            <Chip bg={chip.bg} fg={chip.fg}>
              {t(THREAD_STATUS_LABELS[th.status])}
            </Chip>
          </div>
        )}
      </Section>
      <Section title={t('Location')}>
        {inbox ? (
          <p className="m-0 text-[13px] text-text2">{t('Own folder for this chat, without a project and without Git.')}</p>
        ) : !th.branch ? (
          <p className="m-0 text-[13px] text-text2">{t('No own worktree – works directly in the project folder.')}</p>
        ) : (
          th.branch && (
            <span className="flex min-w-0 items-center gap-1.5 text-[12.5px]">
              <GitBranch size={12} className="flex-none text-muted" />
              <span className="truncate font-mono text-ink2" title={th.branch}>
                {th.branch}
              </span>
            </span>
          )
        )}
        <span className={cx('flex items-center gap-1.5 text-[12.5px]', lockedBy ? 'text-muted' : 'text-ok')}>
          <span className={cx('h-[7px] w-[7px] rounded-full', lockedBy ? 'bg-faint' : 'bg-ok')} />
          {lockedBy ? t('Running on {device}', { device: lockedBy }) : t('On {device}', { device })}
        </span>
        {(usesBrowser || usesApps) && (
          <span className="flex flex-wrap gap-1.5 text-[11.5px] text-text2">
            {usesBrowser && (
              <span className="flex items-center gap-1 rounded-md border border-line px-1.5 py-0.5">
                <Globe size={11} /> Browser
              </span>
            )}
            {usesApps && (
              <span className="flex items-center gap-1 rounded-md border border-line px-1.5 py-0.5">
                <Monitor size={11} /> {t('Apps on this device')}
              </span>
            )}
          </span>
        )}
        <div className="flex flex-wrap gap-1.5 pt-0.5">
          {!elsewhere && <button
            type="button"
            disabled={!th.worktreePath}
            onClick={reveal}
            className="flex items-center gap-1.5 rounded-lg border border-line2 px-2.5 py-1 text-[12.5px] hover:bg-hover disabled:opacity-50"
          >
            <FolderOpen size={13} /> {t('In Finder')}
          </button>}
          {views.map(([k, label, icon]) => (
            <button
              key={k}
              type="button"
              aria-pressed={view === k}
              onClick={() => {
                onView(view === k ? 'log' : k)
                // As an overlay the panel would cover the terminal or changes
                if (overlay) onClose()
              }}
              className={cx('flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[12.5px]', view === k ? 'border-ink bg-ink text-surface' : 'border-line2 hover:bg-hover')}
            >
              {icon} {t(label)}
            </button>
          ))}
        </div>
      </Section>
      {artifacts.length > 0 && (
        <Section title={artifacts.length === 1 ? t('Artifact') : t('{count} artifacts', { count: artifacts.length })}>
          {artifacts.map((a) => (
            <button key={a.id} type="button" onClick={() => onPreview(a)} className="-mx-1.5 flex items-center gap-2 rounded-md px-1.5 py-1 text-left text-[13px] hover:bg-hover">
              <FileText size={14} className="flex-none text-muted" />
              <span className="min-w-0 flex-1 truncate">{a.title}</span>
              <span className="label-mono flex-none text-[11.5px] text-faint">{relTime(a.createdAt)}</span>
            </button>
          ))}
        </Section>
      )}
      <Section title={t('Usage', undefined, 'thread')}>
        <CostGrid cost={cost} className="grid-cols-2!" />
        <p className="m-0 text-[11.5px] leading-[1.5] text-faint">
          {plan ? t('Runs on your subscription ({plan}) – the list price is only a reference value.', { plan }) : t('List price as reported by the harness – nothing estimated.')}
        </p>
      </Section>
    </aside>
  )
}
