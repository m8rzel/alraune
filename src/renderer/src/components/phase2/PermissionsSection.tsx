// Abschnitt „Rechte“ im Kontext-Tab: Stufe des Projekts, erlaubte Ordner, Befehle ohne Rückfrage, immer fragen, abgelehnt, Netzwerk.
// Unten je Harness ehrlich, was davon durchgesetzt wird.
import { useState } from 'react'
import { ChevronDown, ChevronRight, FolderPlus, Plus, ShieldCheck, X } from 'lucide-react'
import { PERMISSION_LEVELS, type NetworkPolicy, type PermissionCheck, type PermissionLevel, type ProjectPermissions } from '@shared/api/phase2'
import { HARNESS_LABELS, type UiEvent } from '@shared/types'
import { act, invoke, useApi } from '../../lib/api'
import { cx } from '../../lib/format'
import { toast } from '../../lib/toast'
import { ConnectorPermissions } from './ConnectorPermissions'
import { LevelPicker } from './GlobalPermissions'
import { AppGrants } from '../browser/AppGrants'
import { HarnessLogo } from '../HarnessLogo'

type ListKey = 'allowedDirs' | 'autoAllow' | 'alwaysAsk' | 'deny' | 'allowTools'

const LISTS: { key: ListKey; title: string; hint: string; placeholder: string; tone: string }[] = [
  { key: 'autoAllow', title: 'Ohne Rückfrage', hint: 'Befehle, die beginnen wie das Muster. „*“ = beliebig.', placeholder: 'z. B. npm run build', tone: 'bg-[#E3F1EA] text-[#2E6B4C]' },
  { key: 'alwaysAsk', title: 'Immer fragen', hint: 'Geht vor „ohne Rückfrage“, auch mitten im Befehl.', placeholder: 'z. B. git push', tone: 'bg-[#F6EBCF] text-[#7A5B12]' },
  { key: 'deny', title: 'Abgelehnt', hint: 'Wird ohne Karte abgelehnt.', placeholder: 'z. B. rm -rf /', tone: 'bg-[#FBE3E1] text-[#A33A31]' },
  { key: 'allowedDirs', title: 'Erlaubte Ordner', hint: 'Projekt- und Thread-Ordner sind immer erlaubt; außerhalb wird gefragt.', placeholder: '/Users/…/anderer-ordner', tone: 'bg-[#F3F1EC] text-[#4A4945]' },
  { key: 'allowTools', title: 'Werkzeuge ohne Rückfrage', hint: 'Werkzeugnamen außer Shell, z. B. WebFetch.', placeholder: 'z. B. WebFetch', tone: 'bg-[#E5ECFB] text-[#3559B8]' }
]

const NETWORK: { id: NetworkPolicy; label: string }[] = [
  { id: 'ask', label: 'Fragen' },
  { id: 'allow', label: 'Erlauben' },
  { id: 'deny', label: 'Ablehnen' }
]

const VERDICT: Record<PermissionCheck['verdict'], { label: string; cls: string }> = {
  allow: { label: 'Ohne Rückfrage', cls: 'bg-[#E3F1EA] text-[#2E6B4C]' },
  ask: { label: 'Rückfrage', cls: 'bg-[#F6EBCF] text-[#7A5B12]' },
  deny: { label: 'Abgelehnt', cls: 'bg-[#FBE3E1] text-[#A33A31]' }
}

function ListEditor({ perms, def, onSave }: { perms: ProjectPermissions; def: (typeof LISTS)[number]; onSave: (key: ListKey, list: string[]) => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  const list = perms[def.key]
  const add = () => {
    const v = draft?.trim()
    setDraft(null)
    if (v && !list.includes(v)) onSave(def.key, [...list, v])
  }
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-baseline gap-2 text-[13px]">
        <span className="font-medium">{def.title}</span>
        <span className="min-w-0 truncate text-xs text-muted">{def.hint}</span>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {list.map((v) => (
          <span key={v} className={cx('flex items-center gap-1 rounded-md px-2 py-[3px] font-mono text-[11.5px]', def.tone)}>
            {v}
            <button aria-label={`${v} entfernen`} className="opacity-60 hover:opacity-100" onClick={() => onSave(def.key, list.filter((x) => x !== v))}>
              <X size={11} />
            </button>
          </span>
        ))}
        {list.length === 0 && draft === null && <span className="text-xs text-faint">keine</span>}
        {draft === null ? (
          <span className="flex gap-1">
            <button onClick={() => setDraft('')} className="flex items-center gap-1 rounded-md border border-dashed border-[#D6D3CC] px-2 py-[2px] text-xs text-muted hover:text-ink">
              <Plus size={11} /> Muster
            </button>
            {def.key === 'allowedDirs' && (
              <button
                onClick={async () => {
                  const dir = await act('projects.pickFolder')
                  if (dir && !list.includes(dir)) onSave(def.key, [...list, dir])
                }}
                className="flex items-center gap-1 rounded-md border border-dashed border-[#D6D3CC] px-2 py-[2px] text-xs text-muted hover:text-ink"
              >
                <FolderPlus size={11} /> Ordner wählen
              </button>
            )}
          </span>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              add()
            }}
          >
            <input
              autoFocus
              value={draft}
              onBlur={add}
              onKeyDown={(e) => e.key === 'Escape' && setDraft(null)}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={def.placeholder}
              className="h-[24px] w-[220px] rounded-md border border-[#DEDBD4] px-2 font-mono text-[11.5px] outline-none"
            />
          </form>
        )}
      </div>
    </div>
  )
}

export function PermissionsSection({ projectId }: { projectId: string }) {
  const changed = (e: UiEvent) => (e.type === 'project.updated' && e.projectId === projectId) || e.type === 'projects.changed'
  const perms = useApi('permissions.get', [projectId], changed)
  const enforcement = useApi('permissions.enforcement', [projectId], changed)
  const global = useApi('permissions.global.get', [], (e) => e.type === 'projects.changed')
  const grants = useApi('browser.grants', [projectId], (e) => e.type === 'decision.updated' && e.projectId === projectId)
  const [open, setOpen] = useState(false)
  const [showHarness, setShowHarness] = useState(false)
  const [probe, setProbe] = useState('')
  const [probeRes, setProbeRes] = useState<PermissionCheck | null>(null)

  const p = perms.data
  const save = async (patch: Partial<ProjectPermissions>) => {
    const res = await act('permissions.save', projectId, patch)
    if (res) {
      perms.reload()
      enforcement.reload()
      setProbeRes(null)
    }
  }
  const setLevel = async (level: PermissionLevel | null) => {
    if (await act('permissions.setLevel', projectId, level)) {
      perms.reload()
      enforcement.reload()
      setProbeRes(null)
    }
  }
  const level = p?.levelOverride ?? global.data?.level ?? null
  const levelLabel = PERMISSION_LEVELS.find((l) => l.id === level)?.label
  const test = async () => {
    if (!probe.trim()) return setProbeRes(null)
    try {
      setProbeRes(await invoke('permissions.check', projectId, 'Bash', { command: probe.trim() }))
    } catch {
      toast.error('Prüfung nicht möglich')
    }
  }

  return (
    <div className="flex flex-col gap-2.5 rounded-xl border border-line p-3.5">
      <button className="flex items-center gap-2 text-left" onClick={() => setOpen((v) => !v)}>
        <ShieldCheck size={15} className="flex-none text-muted" />
        <span className="text-[14px] font-medium">Rechte</span>
        {p && (
          <span className="min-w-0 truncate text-xs text-muted">
            {levelLabel ? `${levelLabel}${p.levelOverride ? '' : ' (global)'} · ` : ''}
            {p.autoAllow.length} ohne Rückfrage · {p.alwaysAsk.length} immer fragen · {p.deny.length} abgelehnt · Netzwerk {NETWORK.find((n) => n.id === p.network)?.label.toLowerCase()}
          </span>
        )}
        <span className="ml-auto text-muted">{open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</span>
      </button>
      {perms.missing && <span className="text-xs text-muted">Rechte sind noch nicht verfügbar.</span>}
      {open && p && (
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <span className="text-[13px] font-medium">Stufe für dieses Projekt</span>
            <LevelPicker value={p.levelOverride ?? null} inherit={global.data?.level} onPick={(l) => void setLevel(l)} />
            {level && level !== 'ask' && (
              <span className="text-xs text-muted">
                {level === 'free'
                  ? 'In „Frei“ gelten nur noch „Abgelehnt“ und Netzwerk „Ablehnen“.'
                  : 'In „Frei im Arbeitsordner“ fragt nur noch die Heikel-Liste (Einstellungen → Rechte), „Abgelehnt“, eigene „Immer fragen“-Muster und ausführungsrelevante Dateien.'}
              </span>
            )}
          </div>
          {LISTS.map((def) => (
            <ListEditor key={def.key} perms={p} def={def} onSave={(key, list) => void save({ [key]: list })} />
          ))}
          <div className="flex items-center gap-2 text-[13px]">
            <span className="font-medium">Netzwerk</span>
            <span className="text-xs text-muted">curl, git push, npm install, WebFetch …</span>
            <span className="ml-auto flex rounded-lg bg-[#F3F1EC] p-0.5">
              {NETWORK.map((n) => (
                <button
                  key={n.id}
                  onClick={() => n.id !== p.network && void save({ network: n.id })}
                  className={cx('h-[24px] rounded-md px-2.5 text-xs', p.network === n.id ? 'bg-white font-medium text-ink shadow-[0_1px_2px_rgba(0,0,0,0.06)]' : 'text-muted hover:text-ink')}
                >
                  {n.label}
                </button>
              ))}
            </span>
          </div>
          <form
            className="flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              void test()
            }}
          >
            <input
              value={probe}
              onChange={(e) => setProbe(e.target.value)}
              placeholder="Befehl testen, z. B. git push origin main"
              className="h-[28px] min-w-0 flex-1 rounded-lg border border-[#E3E1DB] px-2.5 font-mono text-xs outline-none focus:border-[#C9C7C1]"
            />
            <button type="submit" className="h-[28px] rounded-lg border border-[#DEDBD4] px-2.5 text-xs hover:bg-[#F7F6F3]">
              Prüfen
            </button>
          </form>
          {probeRes && (
            <div className="flex items-center gap-2 text-xs">
              <span className={cx('rounded-md px-2 py-[2px] font-medium', VERDICT[probeRes.verdict].cls)}>{VERDICT[probeRes.verdict].label}</span>
              <span className="text-muted">{probeRes.reason}</span>
            </div>
          )}
          <ConnectorPermissions perms={p} onSave={(patch) => void save(patch)} />
          <div className="flex flex-col gap-1.5 border-t border-[#F0EEEA] pt-2.5">
            <span className="text-[13px] font-medium">Websites im Browser</span>
            <span className="text-xs text-muted">Dauerhaft erlaubt für dieses Projekt. Entziehen wirkt ab dem nächsten Browser-Fenster.</span>
            {(grants.data ?? []).length === 0 && <span className="text-xs text-faint">Noch keine Website dauerhaft erlaubt.</span>}
            {(grants.data ?? []).map((g) => (
              <span key={g.site} className="flex items-center gap-2 text-xs">
                <span className="rounded-md bg-[#F3F1EC] px-1.5 py-[1px] font-mono text-[#4A4945]">{g.site}</span>
                <button
                  className="ml-auto text-muted hover:text-[#A33A31]"
                  title={`${g.site} entziehen`}
                  aria-label={`${g.site} entziehen`}
                  onClick={async () => {
                    await act('browser.revokeGrant', projectId, g.site)
                    grants.reload()
                  }}
                >
                  <X size={13} />
                </button>
              </span>
            ))}
          </div>
          <AppGrants projectId={projectId} />
          <div className="flex flex-col gap-1.5 border-t border-[#F0EEEA] pt-2.5">
            <button className="flex items-center gap-1.5 self-start text-[13px] font-medium" onClick={() => setShowHarness((v) => !v)}>
              Was jede Harness davon durchsetzt
              {showHarness ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            </button>
            {showHarness &&
              enforcement.data?.map((e) => (
                <div key={e.harness} className="flex flex-col gap-0.5 text-xs">
                  <span className="flex items-center gap-2">
                    <HarnessLogo harness={e.harness} size={18} className="mr-1 inline-flex align-[-4px]" />
                    <b className="font-medium text-ink">{HARNESS_LABELS[e.harness]}</b>
                    <span className={cx('rounded-md px-1.5 py-[1px]', e.level === 'full' ? 'bg-[#E3F1EA] text-[#2E6B4C]' : e.level === 'partial' ? 'bg-[#F6EBCF] text-[#7A5B12]' : 'bg-[#FBE3E1] text-[#A33A31]')}>
                      {e.level === 'full' ? 'mit Rückfrage' : e.level === 'partial' ? 'teilweise' : 'nicht durchsetzbar'}
                    </span>
                  </span>
                  {e.enforced.map((x) => (
                    <span key={x} className="text-muted">
                      ✓ {x}
                    </span>
                  ))}
                  {e.notEnforced.map((x) => (
                    <span key={x} className="text-[#7A5B12]">
                      ! {x}
                    </span>
                  ))}
                </div>
              ))}
          </div>
        </div>
      )}
    </div>
  )
}
