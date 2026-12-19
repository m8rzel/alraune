// Einstellungen → Speicherort „Nur Speicher“: eigene Geräte über einen Ordner (iCloud Drive, Dropbox, Netzlaufwerk) oder
// einen S3-Bucket abgleichen – ohne Server. Ziel wählen, Grenzen dieses Wegs, Lese-Abstand, Hinweise, Umzug zwischen
// Speicherorten. Einrichten/Koppeln selbst nutzt dieselben Schritte wie beim Server (SyncSettings.tsx).
import { useState } from 'react'
import { FolderOpen } from 'lucide-react'
import { PRODUCT_NAME } from '@shared/brand'
import type { StoreTargetInput, SyncStatus } from '@shared/api/sync'
import { act, friendlyError, invoke } from '../../lib/api'
import { cx } from '../../lib/format'
import { toast } from '../../lib/toast'
import { Select, confirmDialog } from '../controls'
import { Button, Field, Spinner, Switch, inputCls } from '../ui'

/** Was „Nur Speicher“ kann und was nicht – steht bei der Auswahl und im eingerichteten Zustand */
export function StoreLimits() {
  return (
    <div className="flex flex-col gap-1 rounded-lg bg-hover px-3 py-2 text-[12.5px] leading-relaxed text-text2">
      <span>
        <strong className="font-medium text-ink2">Kann:</strong> deine eigenen Geräte abgleichen – Projekte, Chats, Docs, Designs und angehängte Dateien, Ende-zu-Ende
        verschlüsselt. Kein Server, kein Konto, kostenlos.
      </span>
      <span>
        <strong className="font-medium text-ink2">Kann nicht:</strong> mit anderen Personen teilen, Rechte vergeben, Organisationen, Links oder gleichzeitiges Bearbeiten
        live. Änderungen kommen an, sobald sie im Speicher liegen und das andere Gerät nachschaut – bei einem Cloud-Ordner erst, wenn der Dienst sie übertragen hat.
      </span>
    </div>
  )
}

type Kind = 'folder' | 's3'

function ConnectError({ text }: { text: string }) {
  return (
    <span role="alert" data-testid="store-connect-error" className="rounded-md bg-warn-bg px-2.5 py-2 text-[13px] leading-snug text-warn">
      {text}
    </span>
  )
}

/** Ordner oder Bucket wählen und verbinden */
export function StoreTargetForm({ st, onChange }: { st: SyncStatus; onChange: () => void }) {
  const cur = st.store?.target ?? null
  const [kind, setKind] = useState<Kind>(cur?.kind ?? 'folder')
  const [path, setPath] = useState(cur?.kind === 'folder' ? cur.path : '')
  const [endpoint, setEndpoint] = useState(cur?.kind === 's3' ? cur.endpoint : '')
  const [region, setRegion] = useState(cur?.kind === 's3' ? cur.region : 'us-east-1')
  const [bucket, setBucket] = useState(cur?.kind === 's3' ? cur.bucket : '')
  const [prefix, setPrefix] = useState(cur?.kind === 's3' ? cur.prefix : '')
  const [accessKeyId, setAccessKeyId] = useState(cur?.kind === 's3' ? cur.accessKeyId : '')
  const [secret, setSecret] = useState('')
  const [pathStyle, setPathStyle] = useState(cur?.kind === 's3' ? cur.pathStyle : true)
  const [busy, setBusy] = useState(false)
  // Fehler beim Verbinden bleibt am Formular stehen (ein Toast verdeckte die Felder und war nach Sekunden weg)
  const [error, setError] = useState<string | null>(null)

  const connect = async (t: StoreTargetInput) => {
    setBusy(true)
    setError(null)
    try {
      await invoke('sync.storeConnect', t)
      setSecret('')
      onChange()
    } catch (e) {
      setError(friendlyError(e))
    } finally {
      setBusy(false)
    }
  }
  const choose = async () => {
    const dir = await act('sync.storeChooseFolder')
    if (dir) {
      setPath(dir)
      await connect({ kind: 'folder', path: dir })
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <StoreLimits />
      <div className="flex items-center gap-2">
        <span className="text-[13px] font-medium text-ink2">Ort</span>
        <Select<Kind>
          label="Art des Speichers"
          value={kind}
          onChange={(k) => {
            setKind(k)
            setError(null)
          }}
          size="sm"
          options={[
            { value: 'folder', label: 'Ordner', description: 'Lokal, iCloud Drive, Dropbox, OneDrive, Netzlaufwerk' },
            { value: 's3', label: 'S3-Bucket', description: 'AWS, Hetzner, MinIO, Wasabi, R2 …' }
          ]}
        />
      </div>
      {kind === 'folder' ? (
        <form
          className="flex flex-col gap-1.5"
          onSubmit={(e) => {
            e.preventDefault()
            void connect({ kind: 'folder', path })
          }}
        >
          <span className="text-[13px] font-medium text-ink2">Ordner</span>
          <div className="flex gap-2">
            <Button type="button" variant="primary" disabled={busy} onClick={() => void choose()}>
              <FolderOpen size={14} /> Ordner wählen …
            </Button>
            <input className={inputCls} value={path} onChange={(e) => setPath(e.target.value)} placeholder="/Users/name/Library/Mobile Documents/…" spellCheck={false} aria-label="Pfad des Ordners" />
            <Button type="submit" disabled={busy || !path.trim()}>
              {busy ? <Spinner /> : null} Verbinden
            </Button>
          </div>
          <span className="text-xs text-muted">
            Am besten ein Ordner, den dein Cloud-Dienst auf alle Geräte bringt. {PRODUCT_NAME} legt darin den Unterordner „alraune-store-v1“ an – nur verschlüsselte Dateien mit
            Zufallsnamen.
          </span>
          {error && <ConnectError text={error} />}
        </form>
      ) : (
        <form
          className="flex flex-col gap-2.5"
          onSubmit={(e) => {
            e.preventDefault()
            void connect({ kind: 's3', endpoint, region, bucket, prefix, pathStyle, accessKeyId, secretAccessKey: secret })
          }}
        >
          <div className="flex flex-col gap-2.5 @[560px]:flex-row">
            <Field label="Adresse">
              <input className={inputCls} value={endpoint} onChange={(e) => setEndpoint(e.target.value)} placeholder="https://s3.example.com" spellCheck={false} />
            </Field>
            <Field label="Region">
              <input className={inputCls} value={region} onChange={(e) => setRegion(e.target.value)} placeholder="us-east-1" spellCheck={false} />
            </Field>
          </div>
          <div className="flex flex-col gap-2.5 @[560px]:flex-row">
            <Field label="Bucket">
              <input className={inputCls} value={bucket} onChange={(e) => setBucket(e.target.value)} placeholder="mein-bucket" spellCheck={false} />
            </Field>
            <Field label="Ordner im Bucket (optional)">
              <input className={inputCls} value={prefix} onChange={(e) => setPrefix(e.target.value)} placeholder="alraune" spellCheck={false} />
            </Field>
          </div>
          <div className="flex flex-col gap-2.5 @[560px]:flex-row">
            <Field label="Zugangs-Kennung">
              <input className={inputCls} value={accessKeyId} onChange={(e) => setAccessKeyId(e.target.value)} spellCheck={false} autoComplete="off" />
            </Field>
            <Field label="Geheimer Schlüssel" hint={cur?.kind === 's3' ? 'Leer lassen, um den gespeicherten zu behalten' : 'Liegt verschlüsselt im Schlüsselbund dieses Geräts'}>
              <input className={inputCls} type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="off" />
            </Field>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="flex items-center gap-2 text-[13px] text-text2">
              <Switch checked={pathStyle} onChange={setPathStyle} label="Pfad-Stil" /> Pfad-Stil (MinIO und die meisten Anbieter)
            </span>
            <Button type="submit" variant="primary" disabled={busy || !endpoint.trim() || !bucket.trim() || !accessKeyId.trim() || (!secret && cur?.kind !== 's3')}>
              {busy ? <Spinner /> : null} Verbinden
            </Button>
          </div>
          {error && <ConnectError text={error} />}
          <span className="text-xs text-muted">Der Schlüssel braucht nur Lesen, Schreiben, Auflisten und Löschen in diesem Bucket bzw. Ordner.</span>
        </form>
      )}
    </div>
  )
}

const INTERVALS = [
  { value: '15', label: 'alle 15 Sekunden' },
  { value: '60', label: 'jede Minute' },
  { value: '300', label: 'alle 5 Minuten' },
  { value: '900', label: 'alle 15 Minuten' }
]

/** Eingerichtet: wohin, wie oft gelesen wird, Hinweise, Trennen */
export function StoreAccount({ st, onChange }: { st: SyncStatus; onChange: () => void }) {
  const s = st.store
  const t = s?.target
  const label = !t ? '' : t.kind === 'folder' ? t.path : `${t.bucket}${t.prefix ? '/' + t.prefix : ''} · ${t.endpoint}`
  const iv = String(s?.intervalSec ?? 60)
  return (
    <div className="flex flex-col gap-2 text-[14px]">
      <span className="break-all">{label}</span>
      <span className="text-[12.5px] text-muted">
        {s?.otherDevices ? `${s.otherDevices} weitere${s.otherDevices === 1 ? 's' : ''} Gerät${s.otherDevices === 1 ? '' : 'e'} im Speicher` : 'Noch kein weiteres Gerät im Speicher'}
      </span>
      {/* umbrechen statt quetschen: Beschriftung und Auswahl bleiben je eine Zeile */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-text2">
        <span className="whitespace-nowrap">Nach Änderungen schauen</span>
        <span className="w-[170px] flex-none">
          <Select
            label="Abstand zwischen zwei Lesedurchgängen"
            value={INTERVALS.some((o) => o.value === iv) ? iv : '60'}
            onChange={(v) => void act('sync.storeInterval', Number(v)).then((r) => r && onChange())}
            size="sm"
            options={INTERVALS}
          />
        </span>
        <span className="text-xs whitespace-nowrap text-muted">und sofort, wenn du die App öffnest</span>
      </div>
      {!!s?.warnings.length && (
        <div className="flex flex-col gap-1 rounded-lg border border-line2 px-3 py-2 text-[12.5px] text-text2">
          {s.warnings.map((w) => (
            <span key={w} className="flex gap-2">
              <span className="mt-[5px] h-1.5 w-1.5 flex-none rounded-full bg-warn" />
              {w}
            </span>
          ))}
        </div>
      )}
      <span className="text-xs text-muted">
        Anderer Ort (Ordner ↔ S3, eigener Server)? Erst „Nur lokal“ wählen, dann den neuen Ort – abgeglichene Projekte ziehen mit, der alte Speicher bleibt, bis du ihn
        leerst.
      </span>
      <Button
        size="sm"
        variant="ghost"
        className="mt-1 self-start"
        onClick={async () => {
          const ok = await confirmDialog(
            'Dieses Gerät löst sich vom Speicher und vergisst seinen Schlüssel. Alles auf diesem Gerät bleibt erhalten, der Speicher und deine anderen Geräte auch. Zum erneuten Verbinden brauchst du ein anderes Gerät oder die 24 Wörter.',
            { title: 'Vom Speicher trennen?', confirmLabel: 'Trennen' }
          )
          if (ok && (await act('sync.signOut'))) onChange()
        }}
      >
        Trennen
      </Button>
    </div>
  )
}

/** Nach einem Wechsel des Speicherorts: was mitkommt, und der alte Speicher auf Wunsch leeren */
export function MigrationNotice({ st, onChange }: { st: SyncStatus; onChange: () => void }) {
  const m = st.migration
  const [busy, setBusy] = useState(false)
  if (!m) return null
  const waiting = st.phase !== 'ready' && m.projects > 0
  return (
    <div className={cx('flex flex-col gap-2 rounded-xl border border-line2 p-3 text-[13px] leading-relaxed text-text2')}>
      <span className="font-medium text-ink2">Umzug</span>
      <span>
        Alle Daten sind weiter auf diesem Gerät.
        {m.projects > 0 &&
          (waiting
            ? ` ${m.projects} abgeglichene${m.projects === 1 ? 's Projekt schaltet' : ' Projekte schalten'} sich am neuen Ort ein, sobald er eingerichtet ist.`
            : ` ${m.projects === 1 ? 'Das abgeglichene Projekt liegt' : `Die ${m.projects} abgeglichenen Projekte liegen`} jetzt auch am neuen Ort.`)}
        {m.oldLabel ? ` Der alte Speicher (${m.oldLabel}) bleibt unverändert, bis du ihn leerst.` : ' Am alten Ort bleibt alles, wie es ist.'}
      </span>
      <div className="flex flex-wrap gap-2">
        {m.canClearOld && (
          <Button
            size="sm"
            variant="secondary"
            disabled={busy || waiting}
            onClick={async () => {
              const ok = await confirmDialog(
                'Löscht den alten Speicher-Ordner „alraune-store-v1“ mit allen verschlüsselten Daten deiner Geräte. Auf deinen Geräten selbst bleibt alles. Geräte, die noch den alten Speicher nutzen, gleichen danach nicht mehr ab.',
                { title: 'Alten Speicher leeren?', confirmLabel: 'Leeren', danger: true }
              )
              if (!ok) return
              setBusy(true)
              const r = await act('sync.migrationClearOld')
              setBusy(false)
              if (r) {
                toast.success('Alter Speicher geleert')
                onChange()
              }
            }}
          >
            Alten Speicher leeren
          </Button>
        )}
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act('sync.migrationDismiss').then((r) => r && onChange())}>
          {m.canClearOld ? 'Alten Speicher behalten' : 'Ausblenden'}
        </Button>
      </div>
    </div>
  )
}
