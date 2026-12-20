// Einstellungen → Geheimnisse für Live-Seiten: Name, Wert (nur schreiben, nie anzeigen) und Hosts, an die der Wert gehen
// darf. Live-Seiten schreiben {{secret:NAME}}; eingesetzt wird erst in der App (runtime/fetch.ts), Antworten werden geschwärzt.
import { useState } from 'react'
import { KeyRound, Trash2 } from 'lucide-react'
import type { RuntimeSecretView } from '@shared/api/runtime'
import { act, useApi } from '../../lib/api'
import { relTime } from '../../lib/format'
import { toast } from '../../lib/toast'
import { Button, Field, IconButton, inputCls, Spinner } from '../ui'

const parseHosts = (t: string) =>
  t
    .split(/[\s,]+/)
    .map((h) => h.trim().replace(/^https?:\/\//, '').replace(/\/.*$/, ''))
    .filter(Boolean)

export function LiveSecretsSettings() {
  const list = useApi('hub.runtime.secrets.list', [])
  const [editing, setEditing] = useState<RuntimeSecretView | 'new' | null>(null)
  const [removing, setRemoving] = useState<string | null>(null)
  const secrets = list.data ?? []
  return (
    <div className="flex flex-col gap-3 pt-2">
      <p className="text-[13px] text-muted">
        Zugangsdaten, die Live-Seiten für Internet-Adressen brauchen (z. B. ein API-Schlüssel). Eine Seite schreibt nur den Platzhalter <code className="font-mono text-[12px]">{'{{secret:NAME}}'}</code>; den Wert setzt die App ein,
        und nur für die Hosts, die du hier einträgst. Die Seite sieht ihn nie, in Antworten wird er geschwärzt. Die Werte bleiben verschlüsselt auf diesem Gerät.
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
                nur an {s.hosts.join(', ')} · geändert {relTime(s.updatedAt)}
              </span>
            </span>
            {removing === s.name ? (
              <span className="flex items-center gap-2 text-[12.5px]">
                <span className="text-muted">Wirklich entfernen?</span>
                <Button size="sm" onClick={() => setRemoving(null)}>
                  Behalten
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  onClick={async () => {
                    if (await act('hub.runtime.secrets.remove', s.name)) {
                      list.reload()
                      toast.success(`„${s.name}“ entfernt`)
                    }
                    setRemoving(null)
                  }}
                >
                  Entfernen
                </Button>
              </span>
            ) : (
              <>
                <Button size="sm" variant="ghost" onClick={() => setEditing(s)}>
                  Ändern
                </Button>
                <IconButton label={`${s.name} entfernen`} onClick={() => setRemoving(s.name)}>
                  <Trash2 size={14} />
                </IconButton>
              </>
            )}
          </div>
        )
      )}
      {list.data && secrets.length === 0 && editing !== 'new' && <div className="py-3 text-center text-[13px] text-muted">Noch keine Geheimnisse.</div>}
      {editing === 'new' ? (
        <SecretForm initial={null} onDone={() => setEditing(null)} onSaved={() => list.reload()} />
      ) : (
        <div>
          <Button size="sm" onClick={() => setEditing('new')}>
            Geheimnis hinzufügen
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
    toast.success(initial ? `„${initial.name}“ gespeichert` : 'Geheimnis gespeichert')
  }
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-line2 p-3">
      <Field label="Name" hint="Großbuchstaben, Ziffern und _, z. B. GITHUB_TOKEN – so heißt der Platzhalter in der Seite.">
        <input className={inputCls} value={name} disabled={!!initial} onChange={(e) => setName(e.target.value)} placeholder="GITHUB_TOKEN" autoFocus={!initial} />
      </Field>
      <Field label="Wert" hint={initial ? 'Leer lassen, um den gespeicherten Wert zu behalten.' : 'Wird verschlüsselt gespeichert und nie wieder angezeigt.'}>
        <input className={inputCls} type="password" autoComplete="off" value={value} onChange={(e) => setValue(e.target.value)} placeholder={initial ? '••••••••' : ''} />
      </Field>
      <Field label="Nur an diese Hosts" hint="Mit Komma getrennt, z. B. api.github.com oder *.example.com. An andere Adressen schickt die App den Wert nie.">
        <input className={inputCls} value={hosts} onChange={(e) => setHosts(e.target.value)} placeholder="api.github.com" />
      </Field>
      <div className="flex justify-end gap-2">
        <Button size="sm" onClick={onDone} disabled={busy}>
          Abbrechen
        </Button>
        <Button size="sm" variant="primary" onClick={() => void save()} disabled={busy || !name.trim() || !hosts.trim() || (!initial && !value)}>
          Speichern
        </Button>
      </div>
    </div>
  )
}
