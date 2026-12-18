// Seitliches Detail-Panel eines Threads (wie die Zusatzinhalte rechts bei claude.ai): alles, was nicht
// Gespräch ist – Harness und Routing, Arbeitsort, Kosten, Artefakte, Terminal und Änderungen. Bei Bedarf offen.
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

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2 border-b border-line-soft px-4 py-3.5 last:border-b-0">
      <h3 className="m-0 text-[11.5px] font-medium tracking-wide text-muted uppercase">{title}</h3>
      {children}
    </section>
  )
}

export function ThreadDetails({
  thread: t,
  inbox,
  routing,
  cost,
  plan,
  artifacts,
  device,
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
  lockedBy: string | null | undefined
  usesBrowser: boolean
  usesApps: boolean
  view: 'log' | 'terminal' | 'changes'
  onView: (v: 'log' | 'terminal' | 'changes') => void
  onPreview: (a: Artifact) => void
  onClose: () => void
  /** Über dem Verlauf statt daneben (schmales Seitenpanel im Projekt) */
  overlay?: boolean
}) {
  const chip = STATUS_CHIP[t.status]
  const reveal = () => t.worktreePath && void invoke('ui.revealPath', t.worktreePath).then((ok) => !ok && toast.error('Ordner nicht gefunden'))
  const views: ['terminal' | 'changes', string, React.ReactNode][] = [
    ['terminal', 'Terminal', <TerminalSquare key="t" size={14} />],
    ...(inbox ? [] : ([['changes', 'Änderungen', <FileDiff key="c" size={14} />]] as ['changes', string, React.ReactNode][]))
  ]
  return (
    <aside aria-label="Details zum Thread" className={cx('flex w-[300px] flex-none flex-col overflow-y-auto border-l border-line-soft bg-surface', overlay && 'absolute inset-y-0 right-0 z-20 shadow-xl')}>
      <div className="flex items-center justify-between px-4 pt-3 pb-1">
        <span className="text-[13px] font-medium">Details</span>
        <IconButton label="Details schließen" className="h-7 w-7" onClick={onClose}>
          <X size={15} />
        </IconButton>
      </div>
      <Section title="Harness">
        <div className="flex items-center gap-2 text-[13.5px]">
          <HarnessLogo harness={t.harness} size={18} />
          <span>{HARNESS_LABELS[t.harness] ?? t.harness}</span>
          {t.model && <span className="text-muted">· {t.model}</span>}
        </div>
        {routing?.reason && (
          <p className="m-0 text-[12.5px] leading-[1.5] text-muted">
            {routing.reason}
            {routing.fallbackUsed ? ' · Ausweich genutzt' : ''}
          </p>
        )}
        {!inbox && (
          <div className="flex items-center gap-2 text-[12.5px] text-muted">
            Status
            <Chip bg={chip.bg} fg={chip.fg}>
              {THREAD_STATUS_LABELS[t.status]}
            </Chip>
          </div>
        )}
      </Section>
      <Section title="Arbeitsort">
        {inbox ? (
          <p className="m-0 text-[13px] text-text2">Eigener Ordner für diesen Chat, ohne Projekt und ohne Git.</p>
        ) : !t.branch ? (
          <p className="m-0 text-[13px] text-text2">Kein eigener Worktree – arbeitet direkt im Projektordner.</p>
        ) : (
          t.branch && (
            <span className="flex min-w-0 items-center gap-1.5 text-[12.5px]">
              <GitBranch size={12} className="flex-none text-muted" />
              <span className="truncate font-mono text-ink2" title={t.branch}>
                {t.branch}
              </span>
            </span>
          )
        )}
        <span className={cx('flex items-center gap-1.5 text-[12.5px]', lockedBy ? 'text-muted' : 'text-ok')}>
          <span className={cx('h-[7px] w-[7px] rounded-full', lockedBy ? 'bg-faint' : 'bg-ok')} />
          {lockedBy ? `Läuft auf ${lockedBy}` : `Auf ${device}`}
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
                <Monitor size={11} /> Apps auf diesem Gerät
              </span>
            )}
          </span>
        )}
        <div className="flex flex-wrap gap-1.5 pt-0.5">
          <button
            type="button"
            disabled={!t.worktreePath}
            onClick={reveal}
            className="flex items-center gap-1.5 rounded-lg border border-line2 px-2.5 py-1 text-[12.5px] hover:bg-hover disabled:opacity-50"
          >
            <FolderOpen size={13} /> Im Finder
          </button>
          {views.map(([k, label, icon]) => (
            <button
              key={k}
              type="button"
              aria-pressed={view === k}
              onClick={() => {
                onView(view === k ? 'log' : k)
                // Als Overlay würde das Panel Terminal oder Änderungen verdecken
                if (overlay) onClose()
              }}
              className={cx('flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[12.5px]', view === k ? 'border-ink bg-ink text-surface' : 'border-line2 hover:bg-hover')}
            >
              {icon} {label}
            </button>
          ))}
        </div>
      </Section>
      {artifacts.length > 0 && (
        <Section title={artifacts.length === 1 ? 'Artefakt' : `${artifacts.length} Artefakte`}>
          {artifacts.map((a) => (
            <button key={a.id} type="button" onClick={() => onPreview(a)} className="-mx-1.5 flex items-center gap-2 rounded-md px-1.5 py-1 text-left text-[13px] hover:bg-hover">
              <FileText size={14} className="flex-none text-muted" />
              <span className="min-w-0 flex-1 truncate">{a.title}</span>
              <span className="label-mono flex-none text-[11.5px] text-faint">{relTime(a.createdAt)}</span>
            </button>
          ))}
        </Section>
      )}
      <Section title="Verbrauch">
        <CostGrid cost={cost} className="grid-cols-2!" />
        <p className="m-0 text-[11.5px] leading-[1.5] text-faint">
          {plan ? `Läuft über dein Abo (${plan}) – der Listenpreis ist nur ein Rechenwert.` : 'Listenpreis laut Harness – nichts geschätzt.'}
        </p>
      </Section>
    </aside>
  )
}
