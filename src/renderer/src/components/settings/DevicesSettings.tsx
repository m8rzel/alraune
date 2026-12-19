// Einstellungen → Geräte: Geräte im Tailnet, auf denen die App laufen kann (früher eigener Dialog und Teil der Harness-Seite).
import { useState } from 'react'
import { Monitor, RefreshCw } from 'lucide-react'
import { PRODUCT_NAME } from '@shared/brand'
import { act, useApi } from '../../lib/api'
import { cx, relTime } from '../../lib/format'
import { Spinner, Switch } from '../ui'

export function DevicesSettings() {
  const devices = useApi('devices.list', [], (e) => e.type === 'devices.updated')
  const [refreshing, setRefreshing] = useState(false)
  const remote = useApi('remote.enabled', [])
  const list = [...(devices.data ?? [])].sort((a, b) => Number(b.isSelf) - Number(a.isSelf) || Number(b.online) - Number(a.online) || a.name.localeCompare(b.name))
  return (
    <div className="flex flex-col gap-2 pt-2">
      <div className="flex items-center text-[13px] text-muted">
        Geräte im Tailnet, auf denen {PRODUCT_NAME} laufen kann.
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
          <RefreshCw size={12} className={refreshing ? 'animate-spin' : undefined} /> Neu suchen
        </button>
      </div>
      {devices.loading && !devices.data && (
        <div className="flex justify-center py-6">
          <Spinner />
        </div>
      )}
      {devices.missing && (
        <div className="rounded-xl border border-dashed border-line3 p-4 text-center text-[13px] text-muted">Geräte sind noch nicht verfügbar. {PRODUCT_NAME} findet andere Geräte über Tailscale, sobald der Dienst läuft.</div>
      )}
      {devices.error && !devices.missing && !devices.data && <div className="rounded-xl border border-dashed border-line3 p-4 text-center text-[13px] text-muted">{devices.error}</div>}
      {list.map((d) => (
        <div key={d.id} className="flex items-center gap-3 rounded-xl border border-line px-3 py-2.5">
          <Monitor size={18} className="flex-none text-text2" />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-[14px] font-medium">
              {d.name}
              {d.isSelf && <span className="ml-1.5 text-xs font-normal text-muted">dieses Gerät</span>}
            </span>
            <span className="truncate text-xs text-muted">
              {d.os ?? 'unbekanntes System'} · {d.tailscaleIp ?? d.hostname}
              {d.lastSeen && !d.online ? ` · zuletzt ${relTime(d.lastSeen)}` : ''}
            </span>
          </span>
          <span className={cx('flex items-center gap-1.5 text-xs', d.online ? 'text-ok' : 'text-muted')}>
            <span className={cx('h-[7px] w-[7px] rounded-full', d.online ? 'bg-[#2E7D57]' : 'bg-faint')} />
            {d.isSelf ? 'Verbunden' : d.online ? (d.leitstandRunning ? `${PRODUCT_NAME} läuft` : 'Online') : 'Offline'}
          </span>
        </div>
      ))}
      {devices.data && list.length === 0 && <div className="py-4 text-center text-[13px] text-muted">Keine Geräte gefunden. Ist Tailscale verbunden?</div>}
      <div className="mt-2 flex items-start gap-3 rounded-xl border border-line px-3 py-2.5">
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="text-[14px] font-medium">Steuerung vom iPhone</span>
          <span className="text-xs text-muted">
            Die {PRODUCT_NAME}-App auf deinem iPhone darf diesen Mac über Tailscale steuern: Threads starten, Nachrichten senden, stoppen und Entscheidungen beantworten. Nur Geräte mit deinem Tailscale-Konto.
          </span>
        </span>
        <Switch
          label="Steuerung vom iPhone"
          checked={remote.data ?? true}
          disabled={remote.data === undefined}
          onChange={async (on) => {
            await act('remote.setEnabled', on)
            remote.reload()
          }}
        />
      </div>
    </div>
  )
}
