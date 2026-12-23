// Project settings: GitHub connection and connectors (MCP) in this project.
import { connectorTitle } from '@shared/connector-accounts'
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
import { t, tn } from '@shared/i18n'

export function ProjectGithub({ project }: { project: Project }) {
  const local = project.location === 'local'
  const binding = useApi('github.binding', local ? [project.id] : null)
  const [choosing, setChoosing] = useState(false)
  const [repo, setRepo] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  if (!local) return <p className="m-0 text-[13px] text-muted">{t('Connecting GitHub only works for projects on this Mac so far.')}</p>
  if (binding.loading && !binding.data)
    return (
      <div className="flex items-center gap-2 text-[13px] text-muted">
        <Spinner /> {t('Checking …')}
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
            {t('Open')} <ExternalLink size={12} />
          </a>
        )}
      </div>
    )
  }
  if (!b?.isRepo) return <p className="m-0 text-[13px] text-muted">{t('The working folder is not a Git repo. New projects can be cloned directly under “New project → From GitHub”.')}</p>
  if (!choosing)
    return (
      <div className="flex items-center gap-3">
        <span className="flex-1 text-[13px] text-text2">{t('Not connected to GitHub yet. Pull requests from threads need a GitHub repo.')}</span>
        <Button type="button" onClick={() => setChoosing(true)}>
          <BrandSvg id="github" size={14} /> {t('Connect')}
        </Button>
      </div>
    )
  const bind = async () => {
    if (!repo) return
    setBusy(true)
    const res = await act('github.bind', project.id, repo)
    setBusy(false)
    if (res) {
      toast.success(t('Connected to {repo} – nothing was pushed', { repo }))
      setChoosing(false)
      binding.reload()
    }
  }
  return (
    <div className="flex flex-col gap-2">
      <RepoPicker selected={repo} onSelect={(r) => setRepo(r.nameWithOwner)} maxHeight={220} />
      <div className="flex items-center gap-2">
        <span className="flex-1 text-xs text-muted">{t('Only adds the repo as a local remote and checks that the history matches. Nothing is pushed.')}</span>
        <Button type="button" variant="ghost" onClick={() => setChoosing(false)}>
          {t('Cancel')}
        </Button>
        <Button type="button" variant="primary" disabled={!repo || busy} onClick={bind}>
          {busy ? t('Connecting …') : t('Connect')}
        </Button>
      </div>
    </div>
  )
}

/** Turn connectors on and off in a project (also "No project"); managed under "Connectors". */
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
        <Spinner /> {t('Loading connectors …')}
      </div>
    )
  const rows = list.data ?? []
  if (!rows.length)
    return (
      <div className="flex items-center gap-3 text-[13px] text-text2">
        <span className="flex-1">{t('No connectors (MCP servers) set up yet.')}</span>
        <Button type="button" onClick={manage}>
          <Plug size={14} /> {t('Set up connectors')}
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
              title={c.status === 'ok' ? t('Connected') : c.status === 'error' ? (c.statusDetail ?? t('Error')) : t('Not checked yet')}
              className={cx('h-[7px] w-[7px] flex-none rounded-full', c.status === 'ok' ? 'bg-[#2E7D57]' : c.status === 'error' ? 'bg-danger' : 'bg-faint')}
            />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate font-mono text-[13px]">{connectorTitle(c)}</span>
              <span className="truncate text-xs text-muted">
                {!c.enabled ? t('Turned off globally') : c.scope === 'only' ? t('Only in selected projects') : t('In all projects')}
                {c.tools.length ? ` · ${tn(c.tools.length, '{count} tool', '{count} tools')}` : ''}
              </span>
            </span>
            {c.enabled ? (
              <Switch checked={inProject} onChange={(v) => void (busy ? undefined : toggle(c.id, v))} label={t('{name} in this project', { name: connectorTitle(c) })} />
            ) : (
              <span className="text-xs text-muted" title={t('Turn on under “Connectors”')}>
                {t('off')}
              </span>
            )}
          </div>
        ))}
      </div>
      <div className="flex items-center gap-2 text-xs text-muted">
        <span className="flex-1">{t('Applies from a thread’s next run. MCP servers from your own CLI configurations (e.g. ~/.claude.json) are still loaded by the harnesses themselves.')}</span>
        {!hideManage && (
          <button type="button" className="underline hover:text-ink" onClick={manage}>
            {t('Manage')}
          </button>
        )}
      </div>
    </div>
  )
}
