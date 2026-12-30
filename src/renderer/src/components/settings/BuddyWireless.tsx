// The desk buddy without a cable: switch, state of its Wi-Fi, networks. A password goes straight to the device; nothing here or in
// the main process keeps it.
import { useState } from 'react'
import { PRODUCT_NAME } from '@shared/brand'
import type { BuddyNetwork, BuddyStatus, BuddyWifi } from '@shared/api/buddy'
import { t } from '@shared/i18n'
import { act } from '../../lib/api'
import { Button, Switch } from '../ui'

function problemText(p: BuddyWifi['problem']): string | null {
  switch (p) {
    case 'password':
      return t('The password is not right.')
    case 'missing':
      return t('This network is not around right now.')
    case 'address':
      return t('The network hands out no address.')
    case 'failed':
      return t('The buddy could not join the network.')
    case 'mac':
      return t('The buddy does not find this Mac. Are both in the same Wi-Fi? Some networks keep devices apart, guest networks for example.')
    case 'closed':
    case 'apart':
      return t('This Mac does not answer the buddy. The network keeps devices apart, or the firewall of the Mac blocks {product}.', { product: PRODUCT_NAME })
    case 'key':
      return t('The buddy was refused. Plug the cable in once. If that does not help, forget it here, reset it on its display and pair it again.')
    default:
      return null
  }
}

function wifiText(w: BuddyWifi): string {
  if (w.radio === 'online') return t('In the Wi-Fi “{name}”', { name: w.name ?? '' })
  if (w.radio === 'joining') return t('Connecting to “{name}” …', { name: w.name ?? '' })
  return w.scanning ? t('Looking for networks …') : t('In no Wi-Fi yet')
}

function detail(n: BuddyNetwork, w: BuddyWifi): string {
  const signal = [t('not around'), t('weak signal'), t('fair signal'), t('good signal'), t('very good signal')][n.bars]
  return [n.name === w.name && w.radio === 'online' ? t('connected') : n.kept ? t('kept') : n.open ? t('open, without a password') : null, signal].filter(Boolean).join(' · ')
}

function Networks({ wifi: w }: { wifi: BuddyWifi }) {
  const [chosen, setChosen] = useState<string | null>(null)
  const [password, setPassword] = useState('')
  const choose = (name: string | null): void => {
    setChosen(name)
    setPassword('')
  }
  const join = (n: BuddyNetwork): void => {
    if (n.kept || n.open) void act('buddy.wifiJoin', n.name)
    else choose(n.name)
  }
  return (
    <>
      {w.networks.map((n) => (
        <div key={n.name} className="flex flex-col gap-1.5">
          <div className="flex items-center gap-2">
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate">{n.name}</span>
              <span className="text-xs text-muted">{detail(n, w)}</span>
            </span>
            {n.kept && (
              <Button size="sm" variant="ghost" onClick={() => void act('buddy.wifiForget', n.name)}>
                {t('Forget')}
              </Button>
            )}
            {!(n.name === w.name && w.radio === 'online') && n.bars > 0 && chosen !== n.name && (
              <Button size="sm" onClick={() => join(n)}>
                {t('Connect')}
              </Button>
            )}
          </div>
          {chosen === n.name && (
            <form
              className="flex items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault()
                void act('buddy.wifiJoin', n.name, password)
                choose(null)
              }}
            >
              <input
                autoFocus
                type="password"
                autoComplete="off"
                aria-label={t('Wi-Fi password')}
                placeholder={t('Wi-Fi password')}
                maxLength={63}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="h-[30px] min-w-0 flex-1 rounded-lg border border-line3 bg-surface px-2.5 text-[13px] outline-none focus:border-accent"
              />
              <Button size="sm" variant="primary" type="submit" disabled={password.length < 8}>
                {t('Connect')}
              </Button>
              <Button size="sm" variant="ghost" type="button" onClick={() => choose(null)}>
                {t('Cancel')}
              </Button>
            </form>
          )}
        </div>
      ))}
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 text-xs text-muted">{t('Only networks with 2.4 GHz. The password is kept on the buddy, not on this Mac.')}</span>
        <Button size="sm" disabled={w.scanning} onClick={() => void act('buddy.wifiScan')}>
          {t('Search again')}
        </Button>
      </div>
    </>
  )
}

export function BuddyWireless({ status: s }: { status: BuddyStatus }) {
  const problem = s.wifi && problemText(s.wifi.problem)
  // Firmware before 1.2 reports no Wi-Fi
  const old = s.link === 'connected' && !s.settings
  return (
    <div className="flex flex-col gap-2 border-t border-line pt-2.5" data-testid="buddy-wireless">
      <div className="flex items-start gap-3">
        <span className="flex min-w-0 flex-1 flex-col">
          <span>{t('Wireless')}</span>
          <span className="text-xs text-muted">{t('The buddy also connects without a cable in the same Wi-Fi, encrypted and only with this Mac. Nothing goes over the internet.')}</span>
        </span>
        <Switch label={t('Wireless')} checked={s.wireless} onChange={(on) => void act('buddy.setWireless', on)} />
      </div>
      {s.wireless && s.way !== 'air' && <span className="text-xs text-muted">{t('If macOS asks whether {product} may accept incoming connections or find devices in the local network, allow it.', { product: PRODUCT_NAME })}</span>}
      {s.wireless && old && <span className="text-xs text-warn">{t('The software on the buddy is too old for this.')}</span>}
      {s.wireless && s.link !== 'connected' && <span className="text-xs text-muted">{t('Plug the cable in once to set up the Wi-Fi.')}</span>}
      {s.wireless && s.settings && !s.settings.wifi && (
        <div className="flex items-center gap-2">
          <span className="min-w-0 flex-1 text-xs text-muted">{t('The Wi-Fi is switched off on the display.')}</span>
          <Button size="sm" onClick={() => void act('buddy.set', { wifi: true })}>
            {t('Switch on')}
          </Button>
        </div>
      )}
      {s.wireless && s.settings?.wifi && s.wifi && (
        <>
          <span aria-live="polite">{wifiText(s.wifi)}</span>
          {problem && (
            <span className="text-xs text-warn" role="alert">
              {problem}
            </span>
          )}
          <Networks wifi={s.wifi} />
        </>
      )}
    </div>
  )
}
