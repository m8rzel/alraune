// Settings → Devices: devices in the tailnet the app can run on (formerly a separate dialog and part of the harness page).
import { useState } from 'react'
import { Monitor, RefreshCw } from 'lucide-react'
import { PRODUCT_NAME } from '@shared/brand'
import { act, useApi } from '../../lib/api'
import { cx, relTime } from '../../lib/format'
import { Button, Spinner, Switch } from '../ui'
import { t } from '@shared/i18n'
import { BuddySetting } from './BuddySetting'
import { PairDialog } from './PairDialog'

export function DevicesSettings() {
  const devices = useApi('devices.list', [], (e) => e.type === 'devices.updated')
  const pairings = useApi('devices.pairings', [], (e) => e.type === 'devices.updated').data ?? []
  const stateOf = (id: string) => pairings.find((p) => p.id === id)?.state
  const [pairing, setPairing] = useState<{ id: string; name: string } | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const remote = useApi('remote.enabled', [])
  const list = [...(devices.data ?? [])].sort((a, b) => Number(b.isSelf) - Number(a.isSelf) || Number(b.online) - Number(a.online) || a.name.localeCompare(b.name))
  return (
    <div className="flex flex-col gap-2 pt-2">
      <div className="flex items-center text-[13px] text-muted">
        {t('Devices in the tailnet that can run {product}.', { product: PRODUCT_NAME })}
        <button
          className="ml-auto flex items-center gap-1 rounded-md px-2 py-1 text-xs hover:bg-hover hover:text-ink"
          disabled={refreshing}
          onClick={async () => {
            setRefreshing(true)
            await act('devices.refresh')
            devices.reload()
            setRefreshing(false)
          }}
        >
          <RefreshCw size={12} className={refreshing ? 'animate-spin' : undefined} /> {t('Search again')}
        </button>
      </div>
      {devices.loading && !devices.data && (
        <div className="flex justify-center py-6">
          <Spinner />
        </div>
      )}
      {devices.missing && (
        <div className="rounded-xl border border-dashed border-line3 p-4 text-center text-[13px] text-muted">{t('Devices are not available yet. {product} finds other devices via Tailscale as soon as the service is running.', { product: PRODUCT_NAME })}</div>
      )}
      {devices.error && !devices.missing && !devices.data && <div className="rounded-xl border border-dashed border-line3 p-4 text-center text-[13px] text-muted">{devices.error}</div>}
      {list.map((d) => (
        <div key={d.id} className="flex items-center gap-3 rounded-xl border border-line px-3 py-2.5">
          <Monitor size={18} className="flex-none text-text2" />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-[14px] font-medium">
              {d.name}
              {d.isSelf && <span className="ml-1.5 text-xs font-normal text-muted">{t('this device')}</span>}
            </span>
            <span className="truncate text-xs text-muted">
              {d.os ?? t('unknown system')} · {d.tailscaleIp ?? d.hostname}
              {d.lastSeen && !d.online ? ` · ${t('last seen {time}', { time: relTime(d.lastSeen) })}` : ''}
            </span>
            {stateOf(d.id) === 'changed' && <span className="text-xs leading-normal text-muted">{t('{product} was set up anew there. Pair again so keys and sign-ins can go there.', { product: PRODUCT_NAME })}</span>}
          </span>
          {stateOf(d.id) === 'paired' && <span className="text-xs text-muted">{t('Paired')}</span>}
          {(stateOf(d.id) === 'open' || stateOf(d.id) === 'changed') && (
            <Button size="sm" onClick={() => setPairing({ id: d.id, name: d.name })}>
              {t('Pair')}
            </Button>
          )}
          <span className={cx('flex items-center gap-1.5 text-xs', d.online ? 'text-ok' : 'text-muted')}>
            <span className={cx('h-[7px] w-[7px] rounded-full', d.online ? 'bg-[#2E7D57]' : 'bg-faint')} />
            {d.isSelf ? t('Connected') : d.online ? (d.leitstandRunning ? t('{product} running', { product: PRODUCT_NAME }) : t('Online')) : t('Offline')}
          </span>
        </div>
      ))}
      {devices.data && list.length === 0 && <div className="py-4 text-center text-[13px] text-muted">{t('No devices found. Is Tailscale connected?')}</div>}
      <div className="mt-2 flex items-start gap-3 rounded-xl border border-line px-3 py-2.5">
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="text-[14px] font-medium">{t('Control from phone and other computers')}</span>
          <span className="text-xs text-muted">
            {t('The {product} app on your phone and {product} on your other computers may control this Mac via Tailscale: see projects and chats, start threads, send messages, stop and answer decisions. Only devices with your Tailscale account.', { product: PRODUCT_NAME })}
          </span>
        </span>
        <Switch
          label={t('Control from phone and other computers')}
          checked={remote.data ?? true}
          disabled={remote.data === undefined}
          onChange={async (on) => {
            await act('remote.setEnabled', on)
            remote.reload()
          }}
        />
      </div>
      <BuddySetting />
      {pairing && <PairDialog device={pairing} onClose={() => setPairing(null)} />}
    </div>
  )
}
