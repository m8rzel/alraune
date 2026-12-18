// „Aus Link übernehmen“ (Seite „Mit mir geteilt“): Lese-Link einfügen → eigenes, unabhängiges Projekt auf diesem Gerät.
// Geht ohne Konto und ohne Speicherort; bei Passwort-Links fragt das Feld danach (Hauptprozess: sync/link-import.ts).
import { useState } from 'react'
import { Download } from 'lucide-react'
import { PRODUCT_NAME } from '@shared/brand'
import { cx } from '../../lib/format'
import { useStore } from '../../lib/store'
import { toast } from '../../lib/toast'
import { Button, Spinner, inputCls } from '../ui'
import { useShareAct } from './shareApi'

export function LinkImport() {
  const s = useStore()
  const call = useShareAct()
  const [url, setUrl] = useState('')
  const [password, setPassword] = useState('')
  const [needsPassword, setNeedsPassword] = useState(false)
  const [wrong, setWrong] = useState(false)
  const [busy, setBusy] = useState(false)
  const submit = async (): Promise<void> => {
    if (!url.trim() || busy) return
    setBusy(true)
    const r = await call('share.linkImport', url.trim(), needsPassword ? password : null)
    setBusy(false)
    if (!r) return
    if (r.status === 'password') {
      setNeedsPassword(true)
      setWrong(r.wrong)
      return
    }
    toast.success(`„${r.title}“ übernommen – ${r.threads === 1 ? 'ein Thread' : `${r.threads} Threads`}, unabhängig vom Original`)
    setUrl('')
    setPassword('')
    setNeedsPassword(false)
    setWrong(false)
    s.openProject(r.projectId)
  }
  return (
    <form
      className="@container flex flex-col gap-2 rounded-xl border border-line2 p-3.5"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      <h2 className="m-0 text-[13px] font-medium text-muted">Aus Link übernehmen</h2>
      <span className="text-[12.5px] leading-relaxed text-muted">
        Hat dir jemand einen Link geschickt, kannst du ihn als eigenes Projekt in {PRODUCT_NAME} übernehmen. Das ist eine Kopie: Sie hängt nicht am Original, und du brauchst
        dafür kein Konto.
      </span>
      <div className="flex flex-col gap-2 @[520px]:flex-row @[520px]:items-center">
        <input
          className={cx(inputCls, 'h-8 min-w-0 flex-1 font-mono text-[12px]')}
          placeholder="https://…/l/…#…"
          aria-label="Adresse des Links"
          spellCheck={false}
          value={url}
          onChange={(e) => {
            setUrl(e.target.value)
            setNeedsPassword(false)
            setWrong(false)
          }}
        />
        {!needsPassword && (
          <Button type="submit" disabled={busy || !url.trim()} className="self-start @[520px]:self-auto">
            {busy ? <Spinner /> : <Download size={14} />} Übernehmen
          </Button>
        )}
      </div>
      {needsPassword && (
        <div className="flex flex-col gap-1">
          <div className="flex flex-col gap-2 @[520px]:flex-row @[520px]:items-center">
            <input
              type="password"
              autoFocus
              autoComplete="off"
              className={cx(inputCls, 'h-8 @[520px]:max-w-[320px]')}
              placeholder="Passwort des Links"
              aria-label="Passwort des Links"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            <Button type="submit" disabled={busy || !password} className="self-start @[520px]:self-auto">
              {busy ? <Spinner /> : <Download size={14} />} Entsperren und übernehmen
            </Button>
          </div>
          <span className={cx('text-[12px]', wrong ? 'text-danger' : 'text-muted')}>
            {wrong ? 'Das Passwort ist falsch.' : 'Dieser Link ist mit einem Passwort geschützt. Du bekommst es getrennt von der Adresse.'}
          </span>
        </div>
      )}
    </form>
  )
}
