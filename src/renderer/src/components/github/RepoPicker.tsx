// Choosing a GitHub repo via the user's gh CLI: account/organization, search, list (read only).
import { useMemo, useState } from 'react'
import { Lock, RefreshCw, Search } from 'lucide-react'
import type { GithubRepo } from '@shared/api/github'
import { useApi } from '../../lib/api'
import { cx, relTime } from '../../lib/format'
import { Select } from '../controls'
import { BrandSvg } from '../HarnessLogo'
import { IconButton, Spinner } from '../ui'
import { PRODUCT_NAME } from '@shared/brand'
import { t } from '@shared/i18n'

/** Another computer whose gh sign-in is used; left out = this one */
type RepoDevice = { id: string; name: string }

/** Hint when gh is missing or not signed in; otherwise null. Leitstand never signs in by itself. */
export function GithubStatusHint({ device }: { device?: RepoDevice }) {
  const st = useApi('github.status', device ? [device.id] : [])
  if (st.loading && !st.data) return <div className="flex items-center gap-2 text-[13px] text-muted"><Spinner /> {t('Checking GitHub CLI …')}</div>
  if (st.error) return <div role="alert" className="text-[13px] text-danger">{st.error}</div>
  if (!st.data || (st.data.installed && st.data.loggedIn)) return null
  return (
    <div className="flex flex-col gap-1 rounded-xl border border-line2 bg-raised px-3.5 py-3 text-[13px]">
      <b className="font-medium">
        {device
          ? st.data.installed
            ? t('Not signed in to GitHub on {device}', { device: device.name })
            : t('The GitHub CLI is missing on {device}', { device: device.name })
          : st.data.installed
            ? t('GitHub CLI not signed in')
            : t('GitHub CLI missing')}
      </b>
      <span className="text-text2">
        {!device
          ? st.data.hint
          : st.data.installed
            ? t('Run “gh auth login” in the terminal there.')
            : t('Install it there (e.g. “brew install gh”), then run “gh auth login” in the terminal there.')}
      </span>
      <span className="text-muted">{t('Then click “Reload” here – {product} only uses your existing sign-in.', { product: PRODUCT_NAME })}</span>
    </div>
  )
}

export function RepoPicker({ selected, onSelect, maxHeight = 300, device }: { selected: string | null; onSelect: (r: GithubRepo) => void; maxHeight?: number; device?: RepoDevice }) {
  const at = device ? [device.id] as const : [] as const
  const status = useApi('github.status', [...at])
  const ready = !!status.data?.installed && !!status.data?.loggedIn
  const owners = useApi('github.owners', ready ? [...at] : null)
  const [owner, setOwner] = useState('')
  const repos = useApi('github.repos', ready ? [owner || null, ...at] : null)
  const [q, setQ] = useState('')
  const list = useMemo(() => {
    const terms = q.toLowerCase().split(/\s+/).filter(Boolean)
    return (repos.data ?? []).filter((r) => terms.every((term) => `${r.nameWithOwner} ${r.description ?? ''}`.toLowerCase().includes(term)))
  }, [repos.data, q])

  if (!ready)
    return (
      <div className="flex flex-col gap-2">
        <GithubStatusHint key={String(status.loading)} device={device} />
        {!status.loading && (
          <button className="self-start text-[13px] text-muted underline hover:text-ink" onClick={() => status.reload()}>
            {t('Reload')}
          </button>
        )}
      </div>
    )
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <div className="w-[190px] flex-none">
        <Select
          label={t('Account or organization')}
          value={owner}
          onChange={setOwner}
          width={190}
          options={[{ value: '', label: status.data?.account ?? t('Your account'), icon: <BrandSvg id="github" size={14} /> }, ...(owners.data ?? []).map((o) => ({ value: o, label: o }))]}
        />
        </div>
        <label className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-[9px] border border-line2 bg-raised px-2.5">
          <Search size={14} className="flex-none text-muted" />
          <input aria-label={t('Search repos')} className="min-w-0 flex-1 bg-transparent text-[13.5px] outline-none" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('Search repo')} autoFocus />
        </label>
        <IconButton label={t('Reload list')} className="h-9 w-9" onClick={() => repos.reload()}>
          <RefreshCw size={14} />
        </IconButton>
      </div>
      <div role="listbox" aria-label="GitHub-Repos" className="flex flex-col overflow-y-auto rounded-xl border border-line2" style={{ maxHeight }}>
        {repos.loading && !repos.data ? (
          <div className="flex items-center gap-2 px-3 py-3 text-[13px] text-muted">
            <Spinner /> {t('Loading repos …')}
          </div>
        ) : repos.error ? (
          <div className="px-3 py-3 text-[13px] text-danger">{repos.error}</div>
        ) : list.length === 0 ? (
          <div className="px-3 py-3 text-[13px] text-muted">{q ? t('No repo matches the search.') : t('No repos found.')}</div>
        ) : (
          list.map((r) => (
            <button
              key={r.nameWithOwner}
              role="option"
              aria-selected={selected === r.nameWithOwner}
              onClick={() => onSelect(r)}
              className={cx('flex items-center gap-2.5 border-b border-line-soft px-3 py-2 text-left last:border-b-0', selected === r.nameWithOwner ? 'bg-hover' : 'hover:bg-hover')}
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="flex items-center gap-1.5 truncate text-[13.5px]">
                  <span className="truncate">{r.nameWithOwner}</span>
                  {r.isPrivate && <Lock size={12} className="flex-none text-muted" aria-label={t('private')} />}
                  {r.isFork && <span className="flex-none text-xs text-muted">Fork</span>}
                </span>
                {r.description && <span className="truncate text-xs text-muted">{r.description}</span>}
              </span>
              {r.updatedAt && <span className="label-mono flex-none text-xs text-muted">{relTime(r.updatedAt)}</span>}
            </button>
          ))
        )}
      </div>
    </div>
  )
}
