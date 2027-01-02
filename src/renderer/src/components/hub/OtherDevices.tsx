// "Also add on my other devices": the checkbox in every dialog that adds a connector, and the line in the list that says what
// is still waiting. Sending itself happens in the main process (handoff/connector-share.ts).
import { useState } from 'react'
import { ArrowLeftRight, Clock3, X } from 'lucide-react'
import type { ConnectorPending, ConnectorView } from '@shared/api/hub'
import { PRODUCT_NAME } from '@shared/brand'
import { connectorTitle } from '@shared/connector-accounts'
import { t } from '@shared/i18n'
import { act, run, useApi } from '../../lib/api'
import { usePref } from '../../lib/prefs'
import { toast } from '../../lib/toast'
import { Checkbox } from '../controls'
import { PairDialog } from '../settings/PairDialog'
import { Button, IconButton } from '../ui'
import { BringDialog, signInFor, type Computer } from './BringConnectors'

/** On by default; `box` is null without another computer. */
export function useShare(initial = true): { on: boolean; box: React.ReactNode; send: (c: ConnectorView) => void } {
  const devices = useApi('hub.connectors.otherDevices', [], (e) => e.type === 'devices.updated').data ?? []
  const [on, setOn] = useState(initial)
  const label = devices.length === 1 ? t('Also add on {device}', { device: devices[0].name }) : t('Also add on my other devices')
  const box = devices.length ? (
    <label className="flex cursor-pointer items-start gap-2 text-[13px]">
      <Checkbox className="mt-0.5" checked={on} onChange={setOn} label={label} />
      <span className="flex min-w-0 flex-col">
        {label}
        <span className="text-xs leading-normal text-muted">
          {devices.length > 1 && `${devices.map((d) => d.name).join(', ')}. `}
          {t('Keys go along encrypted. If the provider asks you to sign in, you confirm that here, once per device.')}
        </span>
      </span>
    </label>
  ) : null
  return { on: on && devices.length > 0, box, send: (c) => void (on && devices.length > 0 && shareConnector(c)) }
}

/** What is not there yet shows in the list, so only say what has happened. */
async function shareConnector(c: ConnectorView, force = false): Promise<void> {
  const done = await act('hub.connectors.share', c.id, force)
  const names = (result: 'added' | 'exists') => (done ?? []).filter((d) => d.result === result).map((d) => d.device).join(', ')
  if (names('added')) toast.success(t('“{name}” added on {devices} too', { name: connectorTitle(c), devices: names('added') }))
  if (names('exists')) toast.info(t('{devices} already has “{name}”. Nothing was changed there.', { name: connectorTitle(c), devices: names('exists') }))
}

const pendingText = (reason: ConnectorPending['reason'], devices: string): string => {
  if (reason === 'outdated') return t('{devices}: needs an update of {product}, then the connector is added there.', { devices, product: PRODUCT_NAME })
  if (reason === 'check') return t('{devices}: will be added there once it works here.', { devices })
  if (reason === 'signIn') return t('{devices}: will be added there once you are signed in here.', { devices })
  if (reason === 'confirm') return t('{devices}: please confirm the sign-in in the browser once more, it is for this device.', { devices })
  if (reason === 'ask') return t('{devices}: sign in once for this device, then the connector is added there.', { devices })
  if (reason === 'unpaired') return t('{devices}: pair the two devices once, then the connector is added there.', { devices })
  if (reason === 'unpairedThere') return t('{devices}: please confirm the pairing there too, under Settings → Devices.', { devices })
  if (reason === 'failed') return t('{devices}: could not be added there. Trying again.', { devices })
  return t('{devices}: will be added there as soon as both are connected.', { devices })
}

export function PendingDevices({ c, onChanged }: { c: ConnectorView; onChanged: () => void }) {
  const pending = c.pending ?? []
  const reasons = [...new Set(pending.map((p) => p.reason))]
  const [pairing, setPairing] = useState<{ id: string; name: string } | null>(null)
  const link = 'underline decoration-line3 underline-offset-2 hover:text-ink'
  const rows = reasons.map((reason, i) => (
    <div key={reason} className="flex items-start gap-1.5 text-xs text-muted" data-testid="connector-pending">
      <Clock3 size={12} className="mt-0.5 flex-none" />
      <span className="flex min-w-0 flex-wrap gap-x-1.5">
        <span>{pendingText(reason, pending.filter((p) => p.reason === reason).map((p) => p.device).join(', '))}</span>
        {reason === 'ask' &&
          pending.filter((p) => p.reason === reason).map((p) => (
            <button key={p.deviceId} type="button" className={link} onClick={() => void signInFor(c.id, connectorTitle(c), { id: p.deviceId, name: p.device }).then(onChanged)}>
              {pending.length > 1 ? t('Sign in for {device}', { device: p.device }) : t('Sign in')}
            </button>
          ))}
        {(reason === 'check' || reason === 'ask' || reason === 'signIn' || reason === 'confirm') && (
          <button type="button" className={link} onClick={() => void shareConnector(c, true).then(onChanged)}>
            {reason === 'check' ? t('Add anyway') : t('Add without signing in')}
          </button>
        )}
        {reason === 'unpaired' &&
          pending.filter((p) => p.reason === reason).map((p) => (
            <button key={p.deviceId} type="button" className={link} onClick={() => setPairing({ id: p.deviceId, name: p.device })}>
              {pending.length > 1 ? t('Pair {device}', { device: p.device }) : t('Pair')}
            </button>
          ))}
        {i === 0 && (
          <button type="button" className={link} onClick={() => void run('hub.connectors.unshare', c.id).then(onChanged)}>
            {t('Don’t add')}
          </button>
        )}
      </span>
    </div>
  ))
  return (
    <>
      {rows}
      {pairing && <PairDialog device={pairing} onClose={() => setPairing(null)} />}
    </>
  )
}

/** In the connector view: compare with a paired computer at any time; pairing itself is offered once. */
export function OtherMacs() {
  const devices = useApi('hub.connectors.otherDevices', [], (e) => e.type === 'devices.updated').data ?? []
  const pairings = useApi('devices.pairings', [], (e) => e.type === 'devices.updated').data ?? []
  const wanted = useApi('hub.connectors.wanted', [], (e) => e.type === 'connectors.updated' || e.type === 'devices.updated')
  const [later, setLater] = usePref<string[]>('connectors.pairingLater', [])
  const [bring, setBring] = useState<Computer | null>(null)
  const [pair, setPair] = useState<Computer | null>(null)
  const stateOf = (id: string) => pairings.find((p) => p.id === id)?.state
  const paired = devices.filter((d) => stateOf(d.id) === 'paired')
  const open = devices.filter((d) => stateOf(d.id) === 'open' && !later.includes(d.id))
  return (
    <>
      {(paired.length > 0 || open.length > 0) && (
        <div className="-mt-2 flex flex-col gap-2" data-testid="other-computers">
          {open.map((d) => (
            <div key={d.id} className="flex items-center gap-3 rounded-xl border border-line px-3 py-2 text-[13px]">
              <span className="min-w-0 flex-1">{t('Pair {device} once to have your connectors on both computers.', { device: d.name })}</span>
              <Button size="sm" onClick={() => setPair(d)}>
                {t('Pair')}
              </Button>
              <IconButton label={t('Not now')} onClick={() => setLater((l) => [...l, d.id])}>
                <X size={14} />
              </IconButton>
            </div>
          ))}
          {paired.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {paired.map((d) => (
                <Button key={d.id} size="sm" onClick={() => setBring(d)}>
                  <ArrowLeftRight size={12} /> {t('Compare with {device}', { device: d.name })}
                </Button>
              ))}
            </div>
          )}
          {(wanted.data ?? []).map((w) => (
            <div key={w.deviceId} className="flex items-start gap-1.5 text-xs text-muted">
              <Clock3 size={12} className="mt-0.5 flex-none" />
              <span className="flex min-w-0 flex-wrap gap-x-1.5">
                <span>{t('Still coming from {device}: {list}', { device: w.device, list: w.titles.join(', ') })}</span>
                <button type="button" className="underline decoration-line3 underline-offset-2 hover:text-ink" onClick={() => void run('hub.connectors.unwant', w.deviceId).then(wanted.reload)}>
                  {t('Don’t add')}
                </button>
              </span>
            </div>
          ))}
        </div>
      )}
      {bring && <BringDialog device={bring} onClose={() => setBring(null)} />}
      {pair && <PairDialog device={pair} onClose={() => setPair(null)} />}
    </>
  )
}
