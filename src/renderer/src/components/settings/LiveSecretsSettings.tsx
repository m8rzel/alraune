// Einstellungen → Geheimnisse für Live-Seiten: Name, Wert (nur schreiben, nie anzeigen) und Hosts, an die der Wert gehen
// darf. Live-Seiten schreiben {{secret:NAME}}; eingesetzt wird erst in der App (runtime/fetch.ts), Antworten werden geschwärzt.
import { useState } from 'react'
import { KeyRound, Trash2 } from 'lucide-react'
import type { RuntimeSecretView } from '@shared/api/runtime'
import { act, useApi } from '../../lib/api'
import { relTime } from '../../lib/format'
import { toast } from '../../lib/toast'
import { Button, Field, IconButton, inputCls, Spinner } from '../ui'
import { t } from '@shared/i18n'

const parseHosts = (text: string) =>
  text
    .split(/[\s,]+/)
    .map((h) => h.trim().replace(/^https?:\/\//, '').replace(/\/.*$/, ''))
    .filter(Boolean)

export function LiveSecretsSettings() {
  const list = useApi('hub.runtime.secrets.list', [])
  const [editing, setEditing] = useState<RuntimeSecretView | 'new' | null>(null)
  const [removing, setRemoving] = useState<string | null>(null)
  const secrets = list.data ?? []
  const [introBefore, introAfter] = t(
    'Credentials that live pages need for internet addresses (e.g. an API key). A page only writes the placeholder {code}; the app fills in the value, and only for the hosts you enter here. The page never sees it, and it is redacted in responses. The values stay encrypted on this device.'
  ).split('{code}')
  return (
    <div className="flex flex-col gap-3 pt-2">
      <p className="text-[13px] text-muted">
        {introBefore}
        <code className="font-mono text-[12px]">{'{{secret:NAME}}'}</code>
        {introAfter}
      </p>
      {list.loading && !list.data && (
        <div className="flex justify-center py-6">
          <Spinner />
        </div>
      )}
      {secrets.map((s) =>
        editing !== 'new' && editing?.name === s.name ? (
          <SecretForm key={s.name} initial={s} onDone={() => setEditing(null)} onSaved={() => list.reload()} />
        ) : (
          <div key={s.name} className="flex items-center gap-3 rounded-xl border border-line px-3 py-2.5">
            <KeyRound size={16} className="flex-none text-text2" />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate font-mono text-[13px] text-ink">{s.name}</span>
              <span className="truncate text-xs text-muted">
                {t('only to {hosts} · changed {time}', { hosts: s.hosts.join(', '), time: relTime(s.updatedAt) })}
              </span>
            </span>
            {removing === s.name ? (
              <span className="flex items-center gap-2 text-[12.5px]">
                <span className="text-muted">{t('Really remove?')}</span>
                <Button size="sm" onClick={() => setRemoving(null)}>
                  {t('Keep')}
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  onClick={async () => {
                    if (await act('hub.runtime.secrets.remove', s.name)) {
                      list.reload()
                      toast.success(t('“{name}” removed', { name: s.name }))
                    }
                    setRemoving(null)
                  }}
                >
                  {t('Remove')}
                </Button>
              </span>
            ) : (
              <>
                <Button size="sm" variant="ghost" onClick={() => setEditing(s)}>
                  {t('Change')}
                </Button>
                <IconButton label={t('Remove {name}', { name: s.name })} onClick={() => setRemoving(s.name)}>
                  <Trash2 size={14} />
                </IconButton>
              </>
            )}
          </div>
        )
      )}
      {list.data && secrets.length === 0 && editing !== 'new' && <div className="py-3 text-center text-[13px] text-muted">{t('No secrets yet.')}</div>}
      {editing === 'new' ? (
        <SecretForm initial={null} onDone={() => setEditing(null)} onSaved={() => list.reload()} />
      ) : (
        <div>
          <Button size="sm" onClick={() => setEditing('new')}>
            {t('Add secret')}
          </Button>
        </div>
      )}
    </div>
  )
}

function SecretForm({ initial, onDone, onSaved }: { initial: RuntimeSecretView | null; onDone: () => void; onSaved: () => void }) {
  const [name, setName] = useState(initial?.name ?? '')
  const [value, setValue] = useState('')
  const [hosts, setHosts] = useState(initial?.hosts.join(', ') ?? '')
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    const ok = await act('hub.runtime.secrets.save', { name: name.trim().toUpperCase(), ...(value ? { value } : {}), hosts: parseHosts(hosts) })
    setBusy(false)
    if (!ok) return
    onSaved()
    onDone()
    toast.success(initial ? t('“{name}” saved', { name: initial.name }) : t('Secret saved'))
  }
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-line2 p-3">
      <Field label={t('Name')} hint={t('Capital letters, digits and _, e.g. GITHUB_TOKEN – this is the placeholder’s name in the page.')}>
        <input className={inputCls} value={name} disabled={!!initial} onChange={(e) => setName(e.target.value)} placeholder="GITHUB_TOKEN" autoFocus={!initial} />
      </Field>
      <Field label={t('Value')} hint={initial ? t('Leave empty to keep the saved value.') : t('Stored encrypted and never shown again.')}>
        <input className={inputCls} type="password" autoComplete="off" value={value} onChange={(e) => setValue(e.target.value)} placeholder={initial ? '••••••••' : ''} />
      </Field>
      <Field label={t('Only to these hosts')} hint={t('Comma-separated, e.g. api.github.com or *.example.com. The app never sends the value to other addresses.')}>
        <input className={inputCls} value={hosts} onChange={(e) => setHosts(e.target.value)} placeholder="api.github.com" />
      </Field>
      <div className="flex justify-end gap-2">
        <Button size="sm" onClick={onDone} disabled={busy}>
          {t('Cancel')}
        </Button>
        <Button size="sm" variant="primary" onClick={() => void save()} disabled={busy || !name.trim() || !hosts.trim() || (!initial && !value)}>
          {t('Save')}
        </Button>
      </div>
    </div>
  )
}
