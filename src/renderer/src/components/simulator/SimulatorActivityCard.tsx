import { useState } from 'react'
import { ChevronDown, ChevronRight, Smartphone } from 'lucide-react'
import type { SimAction, SimActivityMeta } from '@shared/api/simulator'
import { localeTag, t, tn } from '@shared/i18n'
import { useOpenContent } from '../../lib/contentTabs'
import { useStore } from '../../lib/store'

const LABELS: Record<SimAction, string> = {
  open: 'Opened simulator',
  run: 'Started app',
  snapshot: 'Read screen',
  tap: 'Tapped',
  swipe: 'Swiped',
  type: 'Typed text',
  button: 'Pressed button',
  screenshot: 'Took a screenshot',
  logs: 'Read logs',
  url: 'Opened address',
  close: 'Closed simulator'
}

/** Steps of the agent in the simulator; the picture opens the tab. */
export function SimulatorActivityCard({ meta }: { meta: SimActivityMeta }) {
  const [open, setOpen] = useState(false)
  const openContent = useOpenContent()
  const { threadId } = useStore()
  const last = meta.steps[meta.steps.length - 1]
  return (
    <div className="flex flex-col rounded-[14px] border border-line bg-surface px-3 py-2.5" data-testid="simulator-activity">
      <div className="flex items-center gap-2.5">
        <button
          type="button"
          aria-label={t('Open iPhone simulator')}
          title={t('Open iPhone simulator')}
          onClick={() => threadId && openContent({ kind: 'simulator', threadId, title: t('Simulator') })}
          className="flex h-11 w-7 flex-none items-center justify-center overflow-hidden rounded-md bg-raised2 text-text2"
        >
          {meta.thumbnail ? <img src={meta.thumbnail} alt="" className="h-full w-full object-cover object-top" /> : <Smartphone size={14} />}
        </button>
        <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="flex min-w-0 flex-1 items-center gap-2 text-left">
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-[13px] font-medium">
              {t(LABELS[meta.action])} <span className="font-normal text-muted">· {meta.device}</span>
            </span>
            {last?.detail && <span className="truncate text-xs text-muted">{last.detail}</span>}
          </span>
          {meta.steps.length > 1 && <span className="flex-none text-xs text-muted">{tn(meta.steps.length, '{count} step', '{count} steps')}</span>}
          {meta.steps.length > 1 && (open ? <ChevronDown size={14} className="text-muted" /> : <ChevronRight size={14} className="text-muted" />)}
        </button>
      </div>
      {open && meta.steps.length > 1 && (
        <ol className="m-0 mt-2 flex list-none flex-col gap-1 border-t border-line-soft pt-2 pl-0 text-xs text-text2">
          {meta.steps.map((s, i) => (
            <li key={i} className="flex items-center gap-2">
              <span className="flex-none">{t(LABELS[s.action])}</span>
              {s.detail && <span className="min-w-0 truncate text-muted">{s.detail}</span>}
              <span className="ml-auto flex-none text-faint">{new Date(s.at).toLocaleTimeString(localeTag(), { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}
