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
import { t, tn } from '@shared/i18n'

/** Was „Nur Speicher“ kann und was nicht – steht bei der Auswahl und im eingerichteten Zustand */
export function StoreLimits() {
  return (
    <div className="flex flex-col gap-1 rounded-lg bg-hover px-3 py-2 text-[12.5px] leading-relaxed text-text2">
      <span>
        <strong className="font-medium text-ink2">{t('Can:')}</strong>{' '}
        {t('sync your own devices – projects, chats, docs, designs and attached files, end-to-end encrypted. No server, no account, free.')}
      </span>
      <span>
        <strong className="font-medium text-ink2">{t('Can’t:')}</strong>{' '}
        {t('share with other people, grant rights, organizations, links or simultaneous live editing. Changes arrive as soon as they are in the storage and the other device checks – with a cloud folder only once the service has transferred them.')}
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

  const connect = async (target: StoreTargetInput) => {
    setBusy(true)
    setError(null)
    try {
      await invoke('sync.storeConnect', target)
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
        <span className="text-[13px] font-medium text-ink2">{t('Location', undefined, 'storage')}</span>
        <Select<Kind>
          label={t('Type of storage')}
          value={kind}
          onChange={(k) => {
            setKind(k)
            setError(null)
          }}
          size="sm"
          options={[
            { value: 'folder', label: t('Folder'), description: t('Local, iCloud Drive, Dropbox, OneDrive, network drive') },
            { value: 's3', label: t('S3 bucket'), description: 'AWS, Hetzner, MinIO, Wasabi, R2 …' }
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
          <span className="text-[13px] font-medium text-ink2">{t('Folder')}</span>
          <div className="flex gap-2">
            <Button type="button" variant="primary" disabled={busy} onClick={() => void choose()}>
              <FolderOpen size={14} /> {t('Choose folder …')}
            </Button>
            <input className={inputCls} value={path} onChange={(e) => setPath(e.target.value)} placeholder="/Users/name/Library/Mobile Documents/…" spellCheck={false} aria-label={t('Folder path')} />
            <Button type="submit" disabled={busy || !path.trim()}>
              {busy ? <Spinner /> : null} {t('Connect')}
            </Button>
          </div>
          <span className="text-xs text-muted">
            {t('Ideally a folder your cloud service brings to all devices. {product} creates the subfolder “alraune-store-v1” in it – only encrypted files with random names.', { product: PRODUCT_NAME })}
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
            <Field label={t('Address')}>
              <input className={inputCls} value={endpoint} onChange={(e) => setEndpoint(e.target.value)} placeholder="https://s3.example.com" spellCheck={false} />
            </Field>
            <Field label={t('Region')}>
              <input className={inputCls} value={region} onChange={(e) => setRegion(e.target.value)} placeholder="us-east-1" spellCheck={false} />
            </Field>
          </div>
          <div className="flex flex-col gap-2.5 @[560px]:flex-row">
            <Field label="Bucket">
              <input className={inputCls} value={bucket} onChange={(e) => setBucket(e.target.value)} placeholder={t('my-bucket')} spellCheck={false} />
            </Field>
            <Field label={t('Folder in the bucket (optional)')}>
              <input className={inputCls} value={prefix} onChange={(e) => setPrefix(e.target.value)} placeholder="alraune" spellCheck={false} />
            </Field>
          </div>
          <div className="flex flex-col gap-2.5 @[560px]:flex-row">
            <Field label={t('Access key ID')}>
              <input className={inputCls} value={accessKeyId} onChange={(e) => setAccessKeyId(e.target.value)} spellCheck={false} autoComplete="off" />
            </Field>
            <Field label={t('Secret key')} hint={cur?.kind === 's3' ? t('Leave empty to keep the saved one') : t('Stored encrypted in this device’s keychain')}>
              <input className={inputCls} type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="off" />
            </Field>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="flex items-center gap-2 text-[13px] text-text2">
              <Switch checked={pathStyle} onChange={setPathStyle} label={t('Path style')} /> {t('Path style (MinIO and most providers)')}
            </span>
            <Button type="submit" variant="primary" disabled={busy || !endpoint.trim() || !bucket.trim() || !accessKeyId.trim() || (!secret && cur?.kind !== 's3')}>
              {busy ? <Spinner /> : null} {t('Connect')}
            </Button>
          </div>
          {error && <ConnectError text={error} />}
          <span className="text-xs text-muted">{t('The key only needs read, write, list and delete in this bucket or folder.')}</span>
        </form>
      )}
    </div>
  )
}

const INTERVALS = [
  { value: '15', label: 'every 15 seconds' },
  { value: '60', label: 'every minute' },
  { value: '300', label: 'every 5 minutes' },
  { value: '900', label: 'every 15 minutes' }
]

/** Eingerichtet: wohin, wie oft gelesen wird, Hinweise, Trennen */
export function StoreAccount({ st, onChange }: { st: SyncStatus; onChange: () => void }) {
  const s = st.store
  const target = s?.target
  const label = !target ? '' : target.kind === 'folder' ? target.path : `${target.bucket}${target.prefix ? '/' + target.prefix : ''} · ${target.endpoint}`
  const iv = String(s?.intervalSec ?? 60)
  return (
    <div className="flex flex-col gap-2 text-[14px]">
      <span className="break-all">{label}</span>
      <span className="text-[12.5px] text-muted">
        {s?.otherDevices ? tn(s.otherDevices, '1 more device in the storage', '{count} more devices in the storage') : t('No other device in the storage yet')}
      </span>
      {/* umbrechen statt quetschen: Beschriftung und Auswahl bleiben je eine Zeile */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-text2">
        <span className="whitespace-nowrap">{t('Check for changes')}</span>
        <span className="w-[170px] flex-none">
          <Select
            label={t('Interval between two read passes')}
            value={INTERVALS.some((o) => o.value === iv) ? iv : '60'}
            onChange={(v) => void act('sync.storeInterval', Number(v)).then((r) => r && onChange())}
            size="sm"
            options={INTERVALS.map((o) => ({ ...o, label: t(o.label) }))}
          />
        </span>
        <span className="text-xs whitespace-nowrap text-muted">{t('and immediately when you open the app')}</span>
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
        {t('Different location (folder ↔ S3, own server)? First choose “Local only”, then the new location – synced projects move along, the old storage stays until you empty it.')}
      </span>
      <Button
        size="sm"
        variant="ghost"
        className="mt-1 self-start"
        onClick={async () => {
          const ok = await confirmDialog(
            t('This device detaches from the storage and forgets its key. Everything on this device is kept, and so are the storage and your other devices. To reconnect you need another device or the 24 words.'),
            { title: t('Disconnect from the storage?'), confirmLabel: t('Disconnect') }
          )
          if (ok && (await act('sync.signOut'))) onChange()
        }}
      >
        {t('Disconnect')}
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
      <span className="font-medium text-ink2">{t('Migration')}</span>
      <span>
        {t('All data is still on this device.')}
        {m.projects > 0 &&
          ' ' +
            (waiting
              ? tn(m.projects, '1 synced project switches on at the new location as soon as it is set up.', '{count} synced projects switch on at the new location as soon as it is set up.')
              : tn(m.projects, 'The synced project is now at the new location too.', 'The {count} synced projects are now at the new location too.'))}
        {' '}
        {m.oldLabel ? t('The old storage ({name}) stays unchanged until you empty it.', { name: m.oldLabel }) : t('Everything stays as it is at the old location.')}
      </span>
      <div className="flex flex-wrap gap-2">
        {m.canClearOld && (
          <Button
            size="sm"
            variant="secondary"
            disabled={busy || waiting}
            onClick={async () => {
              const ok = await confirmDialog(
                t('Deletes the old storage folder “alraune-store-v1” with all encrypted data of your devices. Everything stays on your devices themselves. Devices still using the old storage will no longer sync afterwards.'),
                { title: t('Empty old storage?'), confirmLabel: t('Empty', undefined, 'verb'), danger: true }
              )
              if (!ok) return
              setBusy(true)
              const r = await act('sync.migrationClearOld')
              setBusy(false)
              if (r) {
                toast.success(t('Old storage emptied'))
                onChange()
              }
            }}
          >
            {t('Empty old storage')}
          </Button>
        )}
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act('sync.migrationDismiss').then((r) => r && onChange())}>
          {m.canClearOld ? t('Keep old storage') : t('Hide')}
        </Button>
      </div>
    </div>
  )
}
