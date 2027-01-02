// Existing connectors of two paired computers: a list of what is missing where, one button, then the sign-ins one after the other.
// Only adds; comparing and sending happen in the main process (handoff/connector-share.ts).
import { useEffect, useRef, useState } from 'react'
import type { ConnectorBrought, ConnectorComparison, ConnectorOffer } from '@shared/api/hub'
import { PRODUCT_NAME } from '@shared/brand'
import { t, tn } from '@shared/i18n'
import { act, run, useApi } from '../../lib/api'
import { toast } from '../../lib/toast'
import { Checkbox } from '../controls'
import { Button, Modal, Spinner } from '../ui'

export interface Computer {
  id: string
  name: string
}

const stateText = (state: ConnectorComparison['state'], device: string): string => {
  if (state === 'unpairedThere') return t('Please confirm the code on {device} too: Settings → Devices → Pair. Then the list appears here.', { device })
  if (state === 'unpaired') return t('{device} has to be paired again first: Settings → Devices.', { device })
  if (state === 'outdated') return t('{device} needs an update of {product} first.', { device, product: PRODUCT_NAME })
  if (state === 'failed') return t('{device} did not answer as expected. Please try again.', { device })
  return t('{device} cannot be reached right now. Is {product} running there?', { device, product: PRODUCT_NAME })
}

function Offers({ title, items, off, toggle }: { title: string; items: ConnectorOffer[]; off: (o: ConnectorOffer) => boolean; toggle: (o: ConnectorOffer) => void }) {
  if (!items.length) return null
  return (
    <section className="flex flex-col gap-0.5">
      <h3 className="m-0 mb-0.5 text-[13px] font-medium text-ink2">{title}</h3>
      {items.map((o) => {
        const hint = o.maybe ? t('Maybe already there as “{name}”', { name: o.maybe }) : o.nameTaken ? t('Gets a number, the name is taken there') : o.signIn ? t('With its own sign-in') : ''
        return (
          <label key={o.id} className="flex cursor-pointer items-center gap-2.5 rounded-md py-1">
            <Checkbox checked={!off(o)} onChange={() => toggle(o)} label={o.title} />
            <span className="min-w-0 truncate">{o.title}</span>
            {hint && <span className="ml-auto flex-none text-xs text-muted">{hint}</span>}
          </label>
        )
      })}
    </section>
  )
}

export function BringDialog({ device, onClose }: { device: Computer; onClose: () => void }) {
  const list = useApi('hub.connectors.compare', [device.id])
  /** Ticked differently than suggested */
  const [changed, setChanged] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [signIns, setSignIns] = useState<ConnectorBrought['signIns'] | null>(null)
  const c = list.data
  // The other computer still has to confirm: look again until it has
  const waiting = c?.state === 'unpairedThere'
  const { reload } = list
  // The next look only starts after the answer, also after an error
  useEffect(() => {
    if (!waiting || list.loading) return
    const timer = setTimeout(reload, 3000)
    return () => clearTimeout(timer)
  }, [waiting, reload, list.loading])

  const off = (o: ConnectorOffer) => !!o.maybe !== changed.has(o.id)
  const toggle = (o: ConnectorOffer) => setChanged((s) => new Set(s.has(o.id) ? [...s].filter((x) => x !== o.id) : [...s, o.id]))
  const toThere = c?.toThere.filter((o) => !off(o)) ?? []
  const toHere = c?.open ? c.toHere.filter((o) => !off(o)) : []
  const count = toThere.length + toHere.length
  const bring = async () => {
    setBusy(true)
    const r = await act('hub.connectors.bring', device.id, { toThere: toThere.map((o) => o.id), toHere: toHere.map(({ id, title }) => ({ id, title })) })
    setBusy(false)
    if (!r) return list.reload()
    if (r.done) toast.success(tn(r.done, '{count} connector added', '{count} connectors added'))
    if (r.waiting) toast.info(t('The rest follows by itself as soon as both are connected.'))
    if (r.signIns.length) setSignIns(r.signIns)
    else onClose()
  }
  if (signIns) return <SignIns device={device} items={signIns} onClose={onClose} />

  const nothing = c?.state === 'ready' && !c.toThere.length && !c.toHere.length
  return (
    <Modal
      title={t('Connectors on both computers')}
      onClose={onClose}
      width={480}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {c?.state === 'ready' && !nothing ? t('Not now') : t('Close')}
          </Button>
          {c?.state === 'ready' && !nothing && (
            <Button variant="primary" disabled={busy || !count} onClick={() => void bring()}>
              {busy && <Spinner />} {t('Add {count}', { count })}
            </Button>
          )}
          {c && c.state !== 'ready' && !waiting && <Button onClick={list.reload}>{t('Try again')}</Button>}
        </>
      }
    >
      <div className="flex max-h-[60vh] flex-col gap-3.5 overflow-y-auto text-[13px] leading-normal" data-testid="bring-connectors">
        {!c && (list.error ? <span className="text-muted">{list.error}</span> : <Spinner />)}
        {c && c.state !== 'ready' && (
          <span className="flex items-center gap-2">
            {waiting && <Spinner />} {stateText(c.state, device.name)}
          </span>
        )}
        {c?.state === 'ready' && (
          <>
            {nothing && <span>{t('Everything is already on both.')}</span>}
            <Offers title={t('To {device}', { device: device.name })} items={c.toThere} off={off} toggle={toggle} />
            {c.open ? (
              <Offers title={t('From {device} to this computer', { device: device.name })} items={c.toHere} off={off} toggle={toggle} />
            ) : (
              c.toHere.length > 0 && <span className="text-muted">{tn(c.toHere.length, '{count} more is only on {device}. Start there to bring it here.', '{count} more are only on {device}. Start there to bring them here.', { device: device.name })}</span>
            )}
            {(c.both > 0 || !nothing) && (
              <span className="text-xs text-muted">
                {c.different.length ? t('Set up differently on both: {list}. Both stay as they are.', { list: c.different.join(', ') }) : t('Nothing existing is changed.')}
              </span>
            )}
          </>
        )}
      </div>
    </Modal>
  )
}

/** Signs in for another computer and says so if it did not work out. false = not finished, it can be tried again. */
export async function signInFor(id: string, title: string, device: Computer): Promise<boolean> {
  const r = await act('hub.connectors.signInFor', id, device.id)
  if (r === 'single') toast.info(t('“{name}” only allows one sign-in. This computer stays signed in.', { name: title }))
  if (r === 'failed') toast.info(t('The sign-in for {device} did not last. Please sign in there.', { device: device.name }))
  return !!r
}

/** One sign-in after the other, each can be skipped. Closed in between: the connector list still offers them. */
function SignIns({ device, items, onClose }: { device: Computer; items: ConnectorBrought['signIns']; onClose: () => void }) {
  const [at, setAt] = useState(0)
  const [open, setOpen] = useState(false)
  const item = items[at]
  // A sign-in that was skipped may still end later: only the one shown moves on
  const shown = useRef(0)
  const next = () => {
    if (shown.current !== at) return
    setOpen(false)
    if (at + 1 < items.length) setAt((shown.current = at + 1))
    else onClose()
  }
  const signIn = async () => {
    setOpen(true)
    if (!item.deviceId) {
      const c = await act('hub.connectors.oauthSignIn', item.id)
      return c?.oauth?.signedIn ? next() : shown.current === at && setOpen(false)
    }
    if (await signInFor(item.id, item.title, device)) next()
    else if (shown.current === at) setOpen(false)
  }
  const skip = () => {
    if (item.deviceId) void run('hub.connectors.skipSignInFor', item.id, item.deviceId)
    next()
  }
  return (
    <Modal
      title={t('Sign in to “{name}”', { name: item.title })}
      onClose={onClose}
      width={440}
      footer={
        <>
          <Button variant="ghost" onClick={skip}>
            {t('Skip')}
          </Button>
          <Button variant="primary" disabled={open} onClick={() => void signIn()}>
            {open && <Spinner />} {t('Sign in')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-2 text-[13px] leading-normal" data-testid="bring-sign-in">
        <span>{item.deviceId ? t('This sign-in is for {device}. You stay signed in here.', { device: device.name }) : t('This sign-in is for this computer. {device} stays signed in.', { device: device.name })}</span>
        {items.length > 1 && <span className="text-xs text-muted">{t('{n} of {count}', { n: at + 1, count: items.length })}</span>}
      </div>
    </Modal>
  )
}
