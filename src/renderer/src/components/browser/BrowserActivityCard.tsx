import { useState } from 'react'
import { ArrowLeft, Camera, ChevronDown, ChevronRight, Eye, Globe, Keyboard, MousePointerClick, ShieldAlert, X } from 'lucide-react'
import type { BrowserAction, BrowserActivityMeta } from '@shared/api/browser'
import { invoke } from '../../lib/api'
import { cx, translatedLabels } from '../../lib/format'
import { toast } from '../../lib/toast'
import { localeTag, t, tn } from '@shared/i18n'

const LABELS: Record<BrowserAction, string> = translatedLabels({
  open: 'Page opened',
  snapshot: 'Page read',
  click: 'Clicked',
  type: 'Typed',
  screenshot: 'Screenshot',
  back: 'Back',
  close: 'Browser closed',
  blocked: 'Blocked'
})

const ICONS: Record<BrowserAction, typeof Globe> = {
  open: Globe,
  snapshot: Eye,
  click: MousePointerClick,
  type: Keyboard,
  screenshot: Camera,
  back: ArrowLeft,
  close: X,
  blocked: ShieldAlert
}

function siteOf(url: string | null): string | null {
  if (!url) return null
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return null
  }
}

/** Ersatz-Favicon: Anfangsbuchstabe der Website in einer ruhigen Kachel (kein Abruf bei Dritten). */
function SiteTile({ site }: { site: string | null }) {
  const letter = (site ?? '?').charAt(0).toUpperCase()
  let hue = 0
  for (const ch of site ?? '') hue = (hue * 31 + ch.charCodeAt(0)) % 360
  return (
    <span
      className="flex h-7 w-7 flex-none items-center justify-center rounded-lg text-[12px] font-semibold"
      style={{ background: `hsl(${hue} 35% 93%)`, color: `hsl(${hue} 35% 32%)` }}
      aria-hidden
    >
      {site ? letter : <Globe size={14} />}
    </span>
  )
}

/** Browser-Schritte eines Threads: Website, letzte Aktion, Vorschaubild; Klick holt das Fenster nach vorn. */
export function BrowserActivityCard({ meta }: { meta: BrowserActivityMeta }) {
  const [open, setOpen] = useState(false)
  const steps = Array.isArray(meta.steps) ? meta.steps : []
  const site = siteOf(meta.url)
  const Icon = ICONS[meta.action] ?? Globe

  const focus = async () => {
    try {
      const ok = await invoke('browser.focus', meta.windowKey)
      if (!ok) toast.error(t('The browser window is no longer open.'))
    } catch {
      toast.error(t('The browser window is not available.'))
    }
  }

  return (
    <div className="flex flex-col overflow-hidden rounded-[14px] border border-[#E9E7E1] bg-white">
      <button type="button" onClick={() => void focus()} title={t('Bring browser window to front')} className="flex items-center gap-2.5 px-3 py-2.5 text-left transition-colors hover:bg-hover">
        <SiteTile site={site} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex items-center gap-1.5 text-[13px] font-medium text-ink">
            <Icon size={13} className="flex-none text-muted" />
            {LABELS[meta.action] ?? meta.action}
            {steps.length > 1 && <span className="font-normal text-muted">· {tn(steps.length, '{count} step', '{count} steps')}</span>}
          </span>
          <span className="truncate text-xs text-muted" title={meta.url ?? undefined}>
            {meta.title ? `${meta.title} · ` : ''}
            {site ?? meta.url ?? 'Browser'}
          </span>
        </span>
        {meta.thumbnail && <img src={meta.thumbnail} alt={t('Page preview')} className="h-[54px] w-[86px] flex-none rounded-md border border-[#EDEBE6] object-cover object-top" />}
      </button>
      {steps.length > 1 && (
        <>
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            className="flex items-center gap-1 border-t border-[#F0EEEA] px-3 py-1.5 text-left text-xs text-muted hover:text-ink"
          >
            {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            {open ? t('Hide steps') : t('Show steps')}
          </button>
          {open && (
            <ol className="m-0 flex list-none flex-col gap-1 border-t border-[#F0EEEA] px-3 py-2">
              {steps.map((st, i) => {
                const StepIcon = ICONS[st.action] ?? Globe
                return (
                  <li key={i} className={cx('flex items-center gap-2 text-xs', i === steps.length - 1 ? 'text-ink' : 'text-[#4A4945]')}>
                    <StepIcon size={12} className="flex-none text-muted" />
                    <span className="flex-none">{LABELS[st.action] ?? st.action}</span>
                    <span className="min-w-0 truncate text-muted" title={st.url ?? undefined}>
                      {st.detail ?? st.title ?? siteOf(st.url) ?? ''}
                    </span>
                    <span className="ml-auto flex-none text-faint">{new Date(st.at).toLocaleTimeString(localeTag(), { hour: '2-digit', minute: '2-digit' })}</span>
                  </li>
                )
              })}
            </ol>
          )}
        </>
      )}
    </div>
  )
}
