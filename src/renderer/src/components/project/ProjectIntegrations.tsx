// Projekt-Einstellungen: GitHub-Anbindung und Connectors (MCP) in diesem Projekt.
import { useState } from 'react'
import { ExternalLink, Plug } from 'lucide-react'
import type { Project } from '@shared/types'
import { act, useApi } from '../../lib/api'
import { useStore } from '../../lib/store'
import { toast } from '../../lib/toast'
import { cx } from '../../lib/format'
import { RepoPicker } from '../github/RepoPicker'
import { BrandSvg } from '../HarnessLogo'
import { Button, Spinner, Switch } from '../ui'

export function ProjectGithub({ project }: { project: Project }) {
  const local = project.location === 'local'
  const binding = useApi('github.binding', local ? [project.id] : null)
  const [choosing, setChoosing] = useState(false)
  const [repo, setRepo] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  if (!local) return <p className="m-0 text-[13px] text-muted">GitHub-Anbindung geht bisher nur für Projekte auf diesem Mac.</p>
  if (binding.loading && !binding.data)
    return (
      <div className="flex items-center gap-2 text-[13px] text-muted">
        <Spinner /> Prüfe …
      </div>
    )
  const b = binding.data
  if (b?.remote) {
    const name = b.remote.nameWithOwner ?? b.remote.url
    return (
      <div className="flex items-center gap-2.5 rounded-[9px] border border-line2 bg-raised px-3 py-2 text-[13.5px]">
        <BrandSvg id="github" size={16} />
        <span className="min-w-0 flex-1 truncate">
          {name} <span className="text-xs text-muted">({b.remote.name})</span>
        </span>
        {b.remote.nameWithOwner && (
          <a className="flex items-center gap-1 text-xs text-muted hover:text-ink" href={`https://github.com/${b.remote.nameWithOwner}`} target="_blank" rel="noreferrer">
            Öffnen <ExternalLink size={12} />
          </a>
        )}
      </div>
    )
  }
  if (!b?.isRepo) return <p className="m-0 text-[13px] text-muted">Der Arbeitsordner ist kein Git-Repo. Neue Projekte lassen sich unter „Neues Projekt → Von GitHub“ direkt klonen.</p>
  if (!choosing)
    return (
      <div className="flex items-center gap-3">
        <span className="flex-1 text-[13px] text-text2">Noch nicht mit GitHub verbunden. Pull Requests der Threads brauchen ein GitHub-Repo.</span>
        <Button type="button" onClick={() => setChoosing(true)}>
          <BrandSvg id="github" size={14} /> Verbinden
        </Button>
      </div>
    )
  const bind = async () => {
    if (!repo) return
    setBusy(true)
    const res = await act('github.bind', project.id, repo)
    setBusy(false)
    if (res) {
      toast.success(`Mit ${repo} verbunden – nichts wurde gepusht`)
      setChoosing(false)
      binding.reload()
    }
  }
  return (
    <div className="flex flex-col gap-2">
      <RepoPicker selected={repo} onSelect={(r) => setRepo(r.nameWithOwner)} maxHeight={220} />
      <div className="flex items-center gap-2">
        <span className="flex-1 text-xs text-muted">Trägt das Repo nur lokal als Remote ein und prüft, dass die Geschichte zusammenpasst. Es wird nichts gepusht.</span>
        <Button type="button" variant="ghost" onClick={() => setChoosing(false)}>
          Abbrechen
        </Button>
        <Button type="button" variant="primary" disabled={!repo || busy} onClick={bind}>
          {busy ? 'Verbinde …' : 'Verbinden'}
        </Button>
      </div>
    </div>
  )
}

/** Connectors in einem Projekt (auch „Ohne Projekt“) ein- und ausschalten; Verwaltung unter „Connectors“. */
export function ProjectConnectors({ projectId, onManage, hideManage, onChanged }: { projectId: string; onManage?: () => void; hideManage?: boolean; onChanged?: () => void }) {
  const s = useStore()
  const list = useApi('hub.connectors.forProject', [projectId])
  const [busy, setBusy] = useState<string | null>(null)
  const manage =
    onManage ??
    (() => {
      s.setDialog(null)
      s.openSettings('connectors')
    })
  if (list.loading && !list.data)
    return (
      <div className="flex items-center gap-2 text-[13px] text-muted">
        <Spinner /> Lade Connectors …
      </div>
    )
  const rows = list.data ?? []
  if (!rows.length)
    return (
      <div className="flex items-center gap-3 text-[13px] text-text2">
        <span className="flex-1">Noch keine Connectors (MCP-Server) eingerichtet.</span>
        <Button type="button" onClick={manage}>
          <Plug size={14} /> Connectors einrichten
        </Button>
      </div>
    )
  const toggle = async (id: string, on: boolean) => {
    setBusy(id)
    const res = await act('hub.connectors.setForProject', id, projectId, on)
    setBusy(null)
    if (res) {
      list.reload()
      onChanged?.()
    }
  }
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-col overflow-hidden rounded-xl border border-line2">
        {rows.map(({ connector: c, inProject }) => (
          <div key={c.id} className="flex items-center gap-2.5 border-b border-line-soft px-3 py-2 last:border-b-0">
            <span
              title={c.status === 'ok' ? 'Verbunden' : c.status === 'error' ? (c.statusDetail ?? 'Fehler') : 'Noch nicht geprüft'}
              className={cx('h-[7px] w-[7px] flex-none rounded-full', c.status === 'ok' ? 'bg-[#2E7D57]' : c.status === 'error' ? 'bg-danger' : 'bg-faint')}
            />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate font-mono text-[13px]">{c.name}</span>
              <span className="truncate text-xs text-muted">
                {!c.enabled ? 'Global ausgeschaltet' : c.scope === 'only' ? 'Nur in ausgewählten Projekten' : 'In allen Projekten'}
                {c.tools.length ? ` · ${c.tools.length} Werkzeuge` : ''}
              </span>
            </span>
            {c.enabled ? (
              <Switch checked={inProject} onChange={(v) => void (busy ? undefined : toggle(c.id, v))} label={`${c.name} in diesem Projekt`} />
            ) : (
              <span className="text-xs text-muted" title="Unter „Connectors“ einschalten">aus</span>
            )}
          </div>
        ))}
      </div>
      <div className="flex items-center gap-2 text-xs text-muted">
        <span className="flex-1">Gilt ab dem nächsten Lauf eines Threads. MCP-Server aus den eigenen CLI-Konfigurationen (z. B. ~/.claude.json) laden die Harnesses weiterhin selbst.</span>
        {!hideManage && (
          <button type="button" className="underline hover:text-ink" onClick={manage}>
            Verwalten
          </button>
        )}
      </div>
    </div>
  )
}
