import { useState } from 'react'
import { AppWindow, ChevronDown, ChevronRight, Eye, Keyboard, List, MousePointerClick, ShieldAlert, ShieldCheck, SquareArrowUp } from 'lucide-react'
import type { AppControlAction, AppControlActivityMeta } from '@shared/api/browser'
import { act } from '../../lib/api'
import { PRODUCT_NAME } from '@shared/brand'

const LABELS: Record<AppControlAction, string> = {
  status: 'Status geprüft',
  list: 'Apps aufgelistet',
  focus: 'Nach vorn geholt',
  tree: 'Bedienelemente gelesen',
  click: 'Gedrückt',
  type: 'Eingetippt',
  blocked: 'Abgelehnt'
}

const ICONS: Record<AppControlAction, typeof AppWindow> = {
  status: ShieldCheck,
  list: List,
  focus: SquareArrowUp,
  tree: Eye,
  click: MousePointerClick,
  type: Keyboard,
  blocked: ShieldAlert
}

/** Karte „Berechtigung fehlt“ bzw. „bereit“. Der Knopf öffnet nur die Systemeinstellungen, ändert nichts. */
function StatusCard({ meta }: { meta: AppControlActivityMeta }) {
  const missing = Array.isArray(meta.missing) ? meta.missing : []
  return (
    <div className="flex flex-col gap-2 rounded-[14px] border border-[#E6D3A8] bg-[#FFFBF0] px-3 py-2.5" data-testid="app-control-status">
      <div className="flex items-center gap-2 text-[13px] font-medium">
        <AppWindow size={14} className="flex-none text-muted" />
        {meta.trusted ? 'App-Steuerung ist bereit' : 'App-Steuerung: Berechtigung fehlt'}
      </div>
      {missing.length > 0 && (
        <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-xs leading-normal text-[#4A4945]">
          {missing.map((m, i) => (
            <li key={i}>{m}</li>
          ))}
        </ul>
      )}
      {!meta.trusted && meta.platform === 'darwin' && (
        <>
          <span className="text-xs text-muted">{PRODUCT_NAME} fragt die Berechtigung nie selbst an. Bis sie erteilt ist, lehnt die App jede Steuerung ab.</span>
          <button
            type="button"
            onClick={() => void act('appControl.openSettings')}
            className="h-[30px] self-start rounded-lg border border-[#E3E1DB] bg-white px-2.5 text-xs font-medium text-[#4A4945] transition-colors hover:bg-hover"
          >
            Systemeinstellungen öffnen
          </button>
        </>
      )}
    </div>
  )
}

/** Aktivitätskarte der App-Steuerung: Status oder Schritte an einer App. */
export function AppControlCard({ meta }: { meta: AppControlActivityMeta }) {
  const [open, setOpen] = useState(false)
  if (meta.action === 'status' || !Array.isArray(meta.steps)) return <StatusCard meta={meta} />
  const steps = meta.steps
  const last = steps[steps.length - 1]
  const Icon = ICONS[meta.action] ?? AppWindow
  return (
    <div className="flex flex-col rounded-[14px] border border-[#E9E7E1] bg-white px-3 py-2.5" data-testid="app-control-activity">
      <button type="button" className="flex items-center gap-2.5 text-left" onClick={() => setOpen((v) => !v)}>
        <span className="flex h-7 w-7 flex-none items-center justify-center rounded-lg bg-[#F3F1EC] text-[#4A4945]">
          <AppWindow size={14} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex items-center gap-1.5 text-[13px] font-medium">
            <Icon size={13} className={meta.action === 'blocked' ? 'text-[#A33A31]' : 'text-muted'} />
            {LABELS[meta.action] ?? meta.action}
            {meta.app && <span className="truncate font-normal text-muted">· {meta.app}</span>}
          </span>
          {last?.detail && <span className="truncate text-xs text-muted">{last.detail}</span>}
        </span>
        {steps.length > 1 && <span className="flex-none text-xs text-muted">{steps.length} Schritte</span>}
        {steps.length > 1 && <span className="text-muted">{open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</span>}
      </button>
      {open && steps.length > 1 && (
        <ol className="m-0 mt-2 flex list-none flex-col gap-1 border-t border-[#F0EEEA] pt-2 pl-0 text-xs text-[#4A4945]">
          {steps.map((s, i) => {
            const I = ICONS[s.action] ?? AppWindow
            return (
              <li key={i} className="flex items-center gap-2">
                <I size={12} className="flex-none text-muted" />
                <span className="flex-none">{LABELS[s.action] ?? s.action}</span>
                {s.detail && <span className="min-w-0 truncate text-muted">{s.detail}</span>}
                <span className="ml-auto flex-none text-faint">{new Date(s.at).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span>
              </li>
            )
          })}
        </ol>
      )}
    </div>
  )
}
