// Einstellungen → Speicherort & Schlüssel: wo Geteiltes liegt (Nur lokal / Nur Speicher / Eigener Server / gehostete Cloud),
// Anmeldung, Personen-Schlüssel (Wiederherstellung, Kopplung), Geräte und welche Projekte abgeglichen werden.
// „Nur lokal“ ist der Standard: dann gibt es hier nichts weiter zu tun und keine Verbindung.
import { useEffect, useState, type ReactNode } from 'react'
import { Cloud, Copy, ExternalLink, FileDown, FolderSync, HardDrive, KeyRound, Laptop, Link2, RefreshCw, Server, Trash2 } from 'lucide-react'
import { PRODUCT_NAME } from '@shared/brand'
import type { StorageMode, SyncStatus } from '@shared/api/sync'
import { act, friendlyError, invoke, useApi } from '../../lib/api'
import { cx } from '../../lib/format'
import { useStore } from '../../lib/store'
import { toast } from '../../lib/toast'
import { confirmDialog } from '../controls'
import { Button, ProjectIcon, Spinner, Switch, inputCls } from '../ui'
import { WordCheck, WordGrid, WordsInput, cleanWords, wordsReady } from './RecoveryWords'
import { SyncProgressLine } from './SyncProgress'
import { TransfersOverview } from './Transfers'
import { MigrationNotice, StoreAccount, StoreTargetForm } from './StorageSettings'
import { localeTag, t } from '@shared/i18n'

function Row({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-3 border-b border-line-soft py-4 last:border-0 @[600px]:flex-row @[600px]:items-start @[600px]:gap-6">
      <div className="flex flex-none flex-col gap-0.5 @[600px]:w-[180px]">
        <span className="text-[14px] font-medium">{label}</span>
        {hint && <span className="text-[13px] leading-normal text-muted">{hint}</span>}
      </div>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  )
}

const MODES: { id: StorageMode; label: string; hint: string; icon: ReactNode }[] = [
  { id: 'local', label: 'Local only', hint: 'Everything stays on this device. No account, no connection.', icon: <HardDrive size={16} /> },
  { id: 'storage', label: 'Storage only', hint: 'Your own devices via a folder (iCloud, Dropbox) or S3. No server, free.', icon: <FolderSync size={16} /> },
  { id: 'server', label: 'Own server', hint: 'Your server, e.g. in the office or at your hosting provider. No limits.', icon: <Server size={16} /> },
  { id: 'cloud', label: '{product} Cloud', hint: 'Hosted by us, with a plan. End-to-end encrypted.', icon: <Cloud size={16} /> }
]

function ModePicker({ st, onChange }: { st: SyncStatus; onChange: () => void }) {
  const [pick, setPick] = useState<StorageMode>(st.storage.mode)
  const [url, setUrl] = useState(st.storage.url ?? '')
  const [busy, setBusy] = useState(false)
  useEffect(() => setPick(st.storage.mode), [st.storage.mode])

  const apply = async (mode: StorageMode) => {
    if (mode === 'local' && st.storage.mode !== 'local' && st.phase !== 'signed_out') {
      const ok = await confirmDialog(
        st.storage.mode === 'storage'
          ? t('This device disconnects from the storage. All projects, chats and files on this device are kept in full. Nothing changes in the storage or on your other devices.')
          : t('This device disconnects from the server. All projects, chats and files on this device are kept in full. Nothing changes on the server or on your other devices.'),
        {
        title: t('Back to “Local only”?'),
        confirmLabel: t('Disconnect')
        }
      )
      if (!ok) return setPick(st.storage.mode)
    }
    setBusy(true)
    const r = await act('sync.setStorage', { mode, url: mode === 'server' ? url : null })
    setBusy(false)
    if (r) onChange()
    // Eigener Server: Auswahl und Adresse stehen lassen, damit man sie nach der Meldung korrigieren kann
    else if (mode !== 'server') setPick(st.storage.mode)
  }

  return (
    <div className="flex flex-col gap-3">
      <div role="radiogroup" aria-label={t('Location for shared data')} className="grid grid-cols-1 gap-2 @[560px]:grid-cols-2 @[860px]:grid-cols-4">
        {MODES.map((m) => {
          const disabled = m.id === 'cloud' && !st.cloudAvailable
          return (
            <button
              key={m.id}
              role="radio"
              aria-checked={pick === m.id}
              disabled={disabled}
              onClick={() => {
                setPick(m.id)
                if (m.id !== 'server' && m.id !== 'storage' && m.id !== st.storage.mode) void apply(m.id)
              }}
              className={cx(
                'flex min-w-0 flex-col gap-1 rounded-xl border-2 p-3 text-left disabled:cursor-default disabled:opacity-55',
                pick === m.id ? 'border-accent bg-hover' : 'border-line2 enabled:hover:border-line3'
              )}
            >
              <span className="flex items-center gap-2 text-[13.5px] font-medium">
                <span className="text-muted">{m.icon}</span>
                {t(m.label, { product: PRODUCT_NAME })}
              </span>
              <span className="text-[12px] leading-snug text-muted">{disabled ? t('Starting soon. Until then: local only or your own server.') : t(m.hint)}</span>
            </button>
          )
        })}
      </div>
      {pick === 'storage' && (st.storage.mode !== 'storage' || st.phase === 'signed_out') && <StoreTargetForm st={st} onChange={onChange} />}
      {pick === 'server' && (
        <form
          className="flex flex-col gap-1.5"
          onSubmit={(e) => {
            e.preventDefault()
            void apply('server')
          }}
        >
          <span className="text-[13px] font-medium text-ink2">{t('Server address')}</span>
          <div className="flex gap-2">
            <input className={inputCls} aria-label={t('Server address')} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://sync.example.com" autoFocus={st.storage.mode !== 'server'} spellCheck={false} />
            <Button type="submit" variant="primary" disabled={busy || !url.trim() || (st.storage.mode === 'server' && url.trim() === st.storage.url)}>
              {busy ? <Spinner /> : null} {t('Connect')}
            </Button>
          </div>
          <span className="text-xs text-muted">{t('You can set up your own server with Docker in a few minutes – the instructions come with the server.')}</span>
        </form>
      )}
    </div>
  )
}

function SignIn({ st, onChange }: { st: SyncStatus; onChange: () => void }) {
  const [email, setEmail] = useState(st.email ?? '')
  const [code, setCode] = useState('')
  const [company, setCompany] = useState(false)
  const [busy, setBusy] = useState(false)
  const run = async (f: () => Promise<unknown>) => {
    setBusy(true)
    await f()
    setBusy(false)
    onChange()
  }
  if (st.phase === 'code_sent')
    return (
      <form
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          void run(() => act('sync.verifyCode', code))
        }}
      >
        <span className="text-[13.5px]">{t('We sent a code to {email}.', { email: st.email })}</span>
        <div className="flex gap-2">
          <input className={cx(inputCls, 'max-w-[200px] font-mono tracking-widest')} value={code} onChange={(e) => setCode(e.target.value)} placeholder={t('Code')} inputMode="numeric" autoFocus />
          <Button type="submit" variant="primary" disabled={busy || code.replace(/\s/g, '').length < 6}>
            {t('Sign in')}
          </Button>
          <Button type="button" variant="ghost" disabled={busy} onClick={() => void run(() => act('sync.requestCode', st.email ?? email))}>
            {t('Send new code')}
          </Button>
        </div>
      </form>
    )
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault()
        void run(() => act('sync.requestCode', email))
      }}
    >
      {/* Läuft die Anmeldung mit dem Firmenkonto, tritt das E-Mail-Feld zurück (sonst zwei Wege gleichzeitig offen) */}
      {!company && (
        <>
          <span className="text-[13.5px] text-text2">{t('Sign in with your email address. There is no password.')}</span>
          <div className="flex gap-2">
            <input className={inputCls} type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.com" />
            <Button type="submit" variant="primary" disabled={busy || !email.includes('@')}>
              {t('Send code')}
            </Button>
          </div>
        </>
      )}
      <CompanySignIn onChange={onChange} onActive={setCompany} />
    </form>
  )
}

/** „Mit Firmenkonto anmelden“ (OpenID Connect) – nur, wenn der eigene Server das anbietet */
function CompanySignIn({ onChange, onActive }: { onChange: () => void; onActive: (active: boolean) => void }) {
  const [offered, setOffered] = useState(false)
  const [userCode, setUserCode] = useState<string | null>(null)
  useEffect(() => onActive(userCode !== null), [userCode, onActive])
  useEffect(() => {
    let live = true
    invoke('sync.authMethods')
      .then((m) => live && setOffered(m.includes('oidc')))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [])
  useEffect(() => {
    if (!userCode) return
    let stop = false
    const tick = async (): Promise<void> => {
      while (!stop) {
        await new Promise((r) => setTimeout(r, 2000))
        if (stop) return
        try {
          if ((await invoke('sync.oidcPoll')).done) {
            setUserCode(null)
            onChange()
            return
          }
        } catch (x) {
          toast.error(x instanceof Error ? x.message : String(x))
          setUserCode(null)
          return
        }
      }
    }
    void tick()
    return () => {
      stop = true
    }
  }, [userCode, onChange])
  if (!offered) return null
  if (userCode)
    return (
      <div className="flex flex-col gap-2 rounded-lg border border-line2 p-3">
        <span className="text-[13.5px]">{t('Your company’s sign-in page has opened in the browser. Sign in there and then type in this code:')}</span>
        <span className="select-all font-mono text-lg tracking-widest">{userCode}</span>
        <span className="text-[12.5px] leading-snug text-muted">{t('Only enter the code on the page this app just opened – never at someone else’s request.')}</span>
        <div className="flex items-center gap-2 text-xs text-muted">
          <Spinner /> {t('Waiting for sign-in …')}
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              void invoke('sync.oidcCancel').catch(() => undefined)
              setUserCode(null)
            }}
          >
            {t('Cancel')}
          </Button>
        </div>
      </div>
    )
  return (
    <div className="flex items-center gap-2">
      <span className="text-xs text-muted">{t('or')}</span>
      <Button
        type="button"
        variant="secondary"
        onClick={() =>
          void invoke('sync.oidcStart')
            .then((r) => setUserCode(r.userCode))
            .catch((x) => toast.error(x instanceof Error ? x.message : String(x)))
        }
      >
        {t('Sign in with company account')}
      </Button>
    </div>
  )
}

function KeySetup({ onChange }: { onChange: () => void }) {
  const [words, setWords] = useState<string[] | null>(null)
  const [checking, setChecking] = useState(false)
  // Verlassen der Seite verwirft den noch nicht bestätigten Schlüssel
  useEffect(() => () => void invoke('sync.cancelKey').catch(() => undefined), [])

  if (!words)
    return (
      <div className="flex flex-col gap-3">
        <p className="text-[13.5px] leading-relaxed text-text2">
          {t('Everything you share or sync is locked on your device. For that you get a key. For recovery it is given once as 24 words – to write down or print.')}
        </p>
        <Button
          variant="primary"
          className="self-start"
          onClick={async () => {
            const r = await act('sync.createKey')
            if (r) setWords(r.words)
          }}
        >
          <KeyRound size={14} /> {t('Create key')}
        </Button>
      </div>
    )

  if (checking)
    return (
      <WordCheck
        onBack={() => setChecking(false)}
        onConfirm={async (check) => {
          const r = await act('sync.confirmKey', check)
          if (r) {
            toast.success(t('Key set up'))
            onChange()
          }
          return !!r
        }}
      />
    )

  return (
    <div className="flex flex-col gap-3">
      <WordGrid words={words} />
      <p className="rounded-lg bg-hover px-3 py-2 text-[12.5px] leading-relaxed text-text2">
        {t('Without these words and without a set-up device, your data at the storage location is lost – nobody can restore it. Your device does not store the words.')}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => void act('sync.saveRecoveryPdf').then((ok) => ok && toast.success(t('Kit saved – best print it and delete the file afterwards')))}>
          <FileDown size={14} /> {t('Save as PDF')}
        </Button>
        <Button variant="primary" onClick={() => setChecking(true)}>
          {t('I have written them down')}
        </Button>
      </div>
    </div>
  )
}

function NeedsKey({ onChange }: { onChange: () => void }) {
  const [mode, setMode] = useState<'pair' | 'words' | null>(null)
  const [pair, setPair] = useState<{ text: string; qr: string } | null>(null)
  const [pairCode, setPairCode] = useState<string | null>(null)
  const [pairConfirmed, setPairConfirmed] = useState(false)
  const [words, setWords] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!pair) return
    let stop = false
    const tick = async () => {
      if (stop) return
      const r = await invoke('sync.pairPoll').catch((e: unknown) => {
        toast.error(e instanceof Error ? friendlyError(e) : t('Pairing failed'))
        setPair(null)
        return null
      })
      if (!r) return
      if (r.code) setPairCode(r.code)
      if (r.done) {
        toast.success(t('Device paired'))
        onChange()
      } else if (!stop) setTimeout(tick, 2000)
    }
    const timer = setTimeout(tick, 2000)
    return () => {
      stop = true
      clearTimeout(timer)
    }
  }, [pair, onChange])
  useEffect(() => () => void invoke('sync.pairCancel').catch(() => undefined), [])

  if (mode === 'pair' && pair)
    return (
      <div className="flex items-start gap-5">
        <img src={pair.qr} alt={t('Pairing code as QR code')} className="h-[150px] w-[150px] flex-none rounded-lg border border-line2 bg-white p-1" />
        <div className="flex min-w-0 flex-col gap-2 text-[13.5px]">
          <span>{t('On a set-up device, open Settings → Storage & key → “Add device” and paste this text:')}</span>
          <div className="flex gap-2">
            <input readOnly className={cx(inputCls, 'font-mono text-[12px]')} value={pair.text} onFocus={(e) => e.currentTarget.select()} />
            <Button onClick={() => void navigator.clipboard.writeText(pair.text).then(() => toast.success(t('Copied')))}>
              <Copy size={13} /> {t('Copy')}
            </Button>
          </div>
          {pairCode ? (
            <>
              <span>{t('Both devices now show a code. Does it match the other device?')}</span>
              <strong className="font-mono text-[15px] tracking-wider">{pairCode}</strong>
              {pairConfirmed ? (
                <span className="flex items-center gap-2 text-muted">
                  <Spinner /> {t('Waiting for approval on the other device …')}
                </span>
              ) : (
                <div className="flex flex-wrap gap-2">
                  <Button variant="primary" onClick={() => void act('sync.pairConfirm').then((ok) => ok && setPairConfirmed(true))}>
                    {t('The code matches')}
                  </Button>
                  <Button
                    variant="ghost"
                    onClick={() => {
                      void invoke('sync.pairCancel').catch(() => undefined)
                      setPair(null)
                      setMode(null)
                    }}
                  >
                    {t('Doesn’t match – cancel')}
                  </Button>
                </div>
              )}
            </>
          ) : (
            <span className="flex flex-col items-start gap-1">
              <span className="flex items-center gap-2 text-muted">
                <Spinner /> {t('Waiting until the other device has the text …')}
              </span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  void invoke('sync.pairCancel').catch(() => undefined)
                  setPair(null)
                  setMode(null)
                }}
              >
                {t('Cancel')}
              </Button>
            </span>
          )}
        </div>
      </div>
    )

  if (mode === 'words')
    return (
      <form
        className="flex flex-col gap-2"
        onSubmit={async (e) => {
          e.preventDefault()
          setBusy(true)
          const r = await act('sync.restore', cleanWords(words))
          setBusy(false)
          if (r) {
            setWords('')
            toast.success(t('Key restored'))
            onChange()
          }
        }}
      >
        <span className="text-[13.5px] leading-relaxed text-text2">
          {t('Enter the 24 words from your recovery kit. They recreate the same key here as on your old device – your account and everything shared are kept.')}
        </span>
        <WordsInput value={words} onChange={setWords} autoFocus />
        <div className="flex gap-2">
          <Button type="submit" variant="primary" disabled={busy || !wordsReady(words)}>
            {busy ? <Spinner /> : null} {t('Restore')}
          </Button>
          <Button type="button" variant="ghost" onClick={() => setMode(null)}>
            {t('Back')}
          </Button>
        </div>
      </form>
    )

  return (
    <div className="flex flex-col gap-3">
      <span className="text-[13.5px] text-text2">{t('Your account already has a key. Get it onto this device:')}</span>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="primary"
          onClick={async () => {
            const p = await act('sync.pairStart')
            if (p) {
              setPairCode(null)
              setPairConfirmed(false)
              setPair(p)
              setMode('pair')
            }
          }}
        >
          <Laptop size={14} /> {t('Pair with another device')}
        </Button>
        <Button onClick={() => setMode('words')}>
          <KeyRound size={14} /> {t('I no longer have an old device')}
        </Button>
      </div>
    </div>
  )
}

function AddDevice({ onApproved }: { onApproved: () => void }) {
  const [text, setText] = useState('')
  const [code, setCode] = useState<string | null>(null)
  const [waiting, setWaiting] = useState(false)
  const [busy, setBusy] = useState(false)
  const reset = () => {
    setText('')
    setCode(null)
    setWaiting(false)
  }
  // Nach dem Einfügen: warten, bis das neue Gerät seine Zufallszahl aufgedeckt hat – erst dann gibt es den Code
  useEffect(() => {
    if (!waiting) return
    let stop = false
    const tick = async () => {
      if (stop) return
      const r = await invoke('sync.pairInspect', text).catch((e: unknown) => {
        toast.error(e instanceof Error ? friendlyError(e) : t('Pairing failed'))
        setWaiting(false)
        return null
      })
      if (!r || stop) return
      if (r.code) {
        setCode(r.code)
        setWaiting(false)
      } else setTimeout(tick, 1500)
    }
    const timer = setTimeout(tick, 1500)
    return () => {
      stop = true
      clearTimeout(timer)
    }
  }, [waiting, text])
  if (waiting)
    return (
      <div className="flex items-center gap-3 text-[13.5px] text-muted">
        <Spinner /> {t('Waiting for the new device …')}
        <Button variant="ghost" onClick={reset}>
          {t('Cancel')}
        </Button>
      </div>
    )
  if (code)
    return (
      <div className="flex flex-col gap-2 rounded-xl border border-line2 p-3 text-[13.5px]">
        <span>
          {t('Does the new device show the same code?')} <strong className="font-mono text-[15px] tracking-wider">{code}</strong>
        </span>
        <span className="text-[12.5px] text-muted">{t('Only approve if it matches exactly – otherwise someone has changed the text.')}</span>
        <div className="flex gap-2">
          <Button
            variant="primary"
            disabled={busy}
            onClick={async () => {
              setBusy(true)
              const ok = await act('sync.pairApprove', text)
              setBusy(false)
              if (ok) {
                toast.success(t('Approved – the new device is setting itself up now'))
                reset()
                onApproved()
              }
            }}
          >
            {t('Code matches, approve')}
          </Button>
          <Button variant="ghost" onClick={reset}>
            {t('Cancel')}
          </Button>
        </div>
      </div>
    )
  return (
    <form
      className="flex gap-2"
      onSubmit={async (e) => {
        e.preventDefault()
        if (busy) return
        setBusy(true)
        const r = await act('sync.pairInspect', text)
        setBusy(false)
        if (!r) return
        if (r.code) setCode(r.code)
        else setWaiting(true)
      }}
    >
      <input className={cx(inputCls, 'font-mono text-[12px]')} value={text} onChange={(e) => setText(e.target.value)} placeholder={t('Paste pairing text')} aria-label={t('Pairing text from the new device')} spellCheck={false} />
      <Button type="submit" disabled={!text.trim() || busy}>
        <Link2 size={13} /> {t('Add device')}
      </Button>
    </form>
  )
}

function Devices({ storage = false, locked = false }: { storage?: boolean; locked?: boolean }) {
  const devs = useApi('sync.devices', [], (e) => e.type === 'sync.updated')
  // Nach einer Freigabe meldet sich das neue Gerät erst, wenn es seinen Schlüssel geholt hat: bis dahin nachfragen
  const [awaitNew, setAwaitNew] = useState<number | null>(null)
  const count = devs.data?.length ?? 0
  useEffect(() => {
    if (awaitNew === null) return
    if (count > awaitNew) return setAwaitNew(null)
    let tries = 0
    const timer = setInterval(() => {
      if (++tries > 15) {
        clearInterval(timer)
        setAwaitNew(null)
      } else devs.reload()
    }, 2000)
    return () => clearInterval(timer)
    // devs.reload ist stabil genug; neu starten nur bei neuem Stand
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [awaitNew, count])
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col">
        {devs.error && (
          <span className="text-[13px] text-muted">{locked ? t('Locked while the account is marked for deletion.') : t('Devices could not be loaded.')}</span>
        )}
        {devs.data?.map((d) => (
          <div key={d.id} className="flex items-center gap-2.5 border-b border-line-soft py-1.5 last:border-0">
            <Laptop size={15} className="flex-none text-muted" />
            <span className="min-w-0 flex-1 truncate text-[14px]">
              {d.name}
              {d.current && <span className="ml-2 text-[12px] text-muted">{t('this device')}</span>}
            </span>
            {!d.current && (
              <Button
                size="sm"
                variant="ghost"
                onClick={async () => {
                  const ok = await confirmDialog(
                    storage
                      ? t('The data of “{name}” in the storage will be deleted. Whatever is on the device stays there. Without a server, a device that is still running can’t be locked out – it signs itself in again at the next sync.', { name: d.name })
                      : t('“{name}” loses access to the server. Whatever is on the device stays there.', { name: d.name }),
                    { title: t('Remove device?'), confirmLabel: t('Remove'), danger: true }
                  )
                  if (ok && (await act('sync.removeDevice', d.id))) devs.reload()
                }}
              >
                <Trash2 size={13} /> {t('Remove')}
              </Button>
            )}
          </div>
        ))}
      </div>
      <AddDevice onApproved={() => setAwaitNew(devs.data?.length ?? 0)} />
    </div>
  )
}

/** Alraune Cloud: Stufe des Kontos und der Weg zu den Konto-Seiten (Abo, Rechnungen, Export, Löschen) im Browser */
function CloudAccount({ locked = false }: { locked?: boolean }) {
  const billing = useApi('billing.get', [], (e) => e.type === 'share.updated')
  const [busy, setBusy] = useState(false)
  const b = billing.data
  const plan = b?.plans.find((p) => p.tier === b.tier)
  const open = async (section: string) => {
    setBusy(true)
    const r = await act('billing.account', section)
    setBusy(false)
    if (r) toast.info(t('The account page opens in the browser'))
  }
  return (
    <span className="flex flex-col gap-1.5">
      <span className="text-[13px] text-text2">
        {/* Zum Löschen vorgemerkt: der Server sperrt das Abo – dann nur „Konto verwalten“ (dort: Zurücknehmen) */}
        {b ? (
          <>
            {t('Plan', undefined, 'plan')} <span className="font-medium text-ink">{plan?.name ?? b.tier}</span>
          </>
        ) : billing.error ? (
          locked ? t('Plan locked while the account is marked for deletion') : t('Plan not available')
        ) : (
          t('Loading plan …')
        )}
      </span>
      <span className="flex flex-wrap gap-2">
        {b && b.tier === 'free' && (
          <Button size="sm" variant="primary" disabled={busy} onClick={() => void open('abo')}>
            {t('Upgrade')}
          </Button>
        )}
        <Button size="sm" disabled={busy} onClick={() => void open('abo')}>
          <ExternalLink size={13} /> {t('Manage account')}
        </Button>
      </span>
    </span>
  )
}

function Ready({ st, onChange }: { st: SyncStatus; onChange: () => void }) {
  const s = useStore()
  const synced = new Set(st.projects.map((p) => p.id))
  const [busy, setBusy] = useState(false)
  // Archivierte nur, solange sie abgeglichen werden (sonst ließen sie sich nicht mehr ausschalten)
  const projects = (s.projects ?? []).filter((p) => !p.archived || synced.has(p.id))
  const [switching, setSwitching] = useState<string | null>(null)
  return (
    <>
      {st.storage.mode === 'storage' ? (
        <Row label={t('Storage')} hint={t('Without a server: only your own devices – no sharing with others, no links, no organizations.')}>
          <StoreAccount st={st} onChange={onChange} />
        </Row>
      ) : (
      <Row label={t('Account')} hint={t('When sharing, you compare a safety code with the other person – the share dialog shows it.')}>
        <div className="flex flex-col gap-1 text-[14px]">
          <span>{st.email}</span>
          {st.deletionPending && st.error && (
            // Konto beim Server zum Löschen vorgemerkt: volle Meldung (Datum, Weg zum Zurücknehmen) statt abgeschnitten
            <span role="alert" className="mt-1 rounded-md bg-warn-bg px-2.5 py-2 text-[13px] text-warn">
              {st.error}
            </span>
          )}
          {st.storage.mode === 'cloud' && <CloudAccount locked={st.deletionPending} />}
          <Button
            size="sm"
            variant="ghost"
            className="mt-1 self-start"
            onClick={async () => {
              const ok = await confirmDialog(t('This device signs out and forgets its key. Everything on this device is kept. To sign in again you need another device or the 24 words.'), {
                title: t('Sign out?'),
                confirmLabel: t('Sign out')
              })
              if (ok && (await act('sync.signOut'))) onChange()
            }}
          >
            {t('Sign out')}
          </Button>
        </div>
      </Row>
      )}
      <Row label={t('Devices')}>
        <Devices storage={st.storage.mode === 'storage'} locked={st.deletionPending} />
      </Row>
      <Row label={t('Sync')} hint={t('Projects you switch on here appear on your other devices – encrypted.')}>
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-2 text-[13px] text-text2">
            <span className={cx('h-2 w-2 rounded-full', st.error ? 'bg-warn' : st.online ? 'bg-ok' : 'bg-line3')} />
            {/* Meldungen ganz zeigen (umbrechen), nur die kurze Zeitangabe wird gekürzt */}
            <span className={cx('min-w-0 flex-1', !st.error && 'truncate')}>
              {st.error ??
                (st.lastSyncAt
                  ? t('Last synced {time}', { time: new Date(st.lastSyncAt).toLocaleTimeString(localeTag(), { hour: '2-digit', minute: '2-digit' }) })
                  : t('Not synced yet'))}
            </span>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={async () => {
                setBusy(true)
                await act('sync.now')
                setBusy(false)
              }}
            >
              <RefreshCw size={13} className={busy ? 'animate-spin' : undefined} /> {t('Sync now')}
            </Button>
          </div>
          <SyncProgressLine />
          <div className="flex flex-col">
            {projects.map((p) => (
              <div key={p.id} className="flex items-center gap-2.5 border-b border-line-soft py-1.5 last:border-0">
                <ProjectIcon id={p.id} name={p.name} color={p.color} size={20} />
                <span className="min-w-0 flex-1 truncate text-[14px]">{p.name}</span>
                <Switch
                  checked={synced.has(p.id)}
                  disabled={switching !== null}
                  label={t('{name} on my devices', { name: p.name })}
                  onChange={(on) => {
                    setSwitching(p.id)
                    void act('sync.setProject', p.id, on).finally(() => {
                      setSwitching(null)
                      onChange()
                    })
                  }}
                />
              </div>
            ))}
          </div>
          <span className="text-[12px] text-muted">
            {t('Included: project, chats and messages. Never included: files from your folders, logins and keys. If you share a project with others, local paths and command lines are dropped there too.')}
          </span>
        </div>
      </Row>
      <Row
        label={t('Transfers')}
        hint={t('Attached files of synced and shared projects – encrypted and in parts, with no fixed size limit. With the hosted service, your plan’s limit applies.')}
      >
        <TransfersOverview />
      </Row>
    </>
  )
}

export function SyncSettings() {
  const st = useApi('sync.status', [], (e) => e.type === 'sync.updated')
  const reload = st.reload
  if (!st.data) return <Spinner />
  const d = st.data
  return (
    <div className="@container">
      <Row label={t('Location for shared data')} hint={t('The default is “Local only”. Sharing and syncing are always a deliberate decision.')}>
        <ModePicker st={d} onChange={reload} />
      </Row>
      {d.migration && (
        <Row label={t('Migration')}>
          <MigrationNotice st={d} onChange={reload} />
        </Row>
      )}
      {(d.phase === 'signed_out' || d.phase === 'code_sent') && d.storage.mode !== 'storage' && (
        <Row label={t('Sign in')}>
          <SignIn st={d} onChange={reload} />
        </Row>
      )}
      {d.phase === 'needs_setup' && (
        <Row label={t('Key')} hint={d.email ? t('Signed in as {email}. Set it up once, then everything runs by itself.', { email: d.email }) : t('Set it up once, then everything runs by itself.')}>
          <KeySetup onChange={reload} />
        </Row>
      )}
      {d.phase === 'needs_key' && (
        <Row label={t('Key')}>
          <NeedsKey onChange={reload} />
        </Row>
      )}
      {d.phase === 'ready' && <Ready st={d} onChange={reload} />}
    </div>
  )
}
