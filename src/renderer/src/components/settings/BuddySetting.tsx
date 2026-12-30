// Settings → Devices → Desk buddy: switch on, pair with the code from its display, forget.
import { useState } from 'react'
import { PRODUCT_NAME } from '@shared/brand'
import type { BuddyStatus } from '@shared/api/buddy'
import { t } from '@shared/i18n'
import { act, useApi } from '../../lib/api'
import { cx } from '../../lib/format'
import { confirmDialog } from '../controls'
import { Button, Switch } from '../ui'
import { BuddyDeviceSettings } from './BuddyDeviceSettings'
import { BuddyWireless } from './BuddyWireless'

function linkText(s: BuddyStatus): string {
  switch (s.link) {
    case 'connected':
      return s.way === 'air' ? t('Connected without a cable') : t('Connected with the cable')
    case 'code':
      return t('The display shows a code of six digits.')
    case 'unpaired':
      return t('Buddy found, not paired yet')
    case 'waiting':
      return t('No answer from the device yet. Is the buddy software on it?')
    case 'foreign':
      return t('This is not the paired buddy. It gets no data and cannot control anything.')
    case 'taken':
      return t('This buddy belongs to another Mac. Reset it on its display (gear, Device), then the pairing goes on by itself.')
    case 'forgotten':
      return t('The buddy was reset and no longer knows this Mac. Forget it here and pair it again.')
    case 'version':
      return t('The software on the buddy does not match this version of {product}.', { product: PRODUCT_NAME })
    case 'nokey':
      return t('This Mac cannot read the stored key of the buddy. Forget it here, reset it on its display and pair it again.')
    case 'busy':
      return t('The USB port is in use by another program.')
    default:
      return s.paired ? (s.wireless ? t('Not connected. The buddy connects by itself in the same Wi-Fi, or with a USB data cable.') : t('Not connected. Plug the buddy in with a USB data cable.')) : s.candidates.length ? t('Device found on USB') : t('No device found. Plug the buddy in with a USB data cable.')
  }
}

export function BuddySetting() {
  const status = useApi('buddy.status', [], (e) => e.type === 'buddy.updated')
  const [code, setCode] = useState('')
  const [hint, setHint] = useState<string | null>(null)
  const s = status.data
  if (!s?.supported) return null

  const submit = async (): Promise<void> => {
    const r = await act('buddy.enterCode', code)
    setCode('')
    setHint(r === 'wrong' ? t('That is not the code on the display.') : r === 'expired' ? t('The code has expired. Please pair again.') : null)
  }
  const forget = async (): Promise<void> => {
    const text = s.link === 'connected' || s.link === 'forgotten' ? t('It is locked out at once. To use it again you pair it with the cable.') : t('It is locked out at once. To use it again, reset it on its display (gear, Device) and pair it with the cable.')
    if (await confirmDialog(text, { title: t('Forget this buddy?'), confirmLabel: t('Forget device'), danger: true })) void act('buddy.unpair')
  }
  const pair = (serial: string): void => {
    setHint(null)
    void act('buddy.pair', serial)
  }

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-line px-3 py-2.5" data-testid="buddy-setting">
      <div className="flex items-start gap-3">
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="text-[14px] font-medium">{t('Desk buddy')}</span>
          <span className="text-xs text-muted">
            {t('A small display on the desk shows threads, questions and limits. You can answer ordinary questions there and speak tasks. Whatever looks like a push, a payment, a key or a lasting permission is only shown there, you confirm it here.')}
          </span>
        </span>
        <Switch label={t('Desk buddy')} checked={s.enabled} onChange={(on) => void act('buddy.setEnabled', on)} />
      </div>
      {s.enabled && (
        <div className="flex flex-col gap-2 border-t border-line pt-2.5 text-[13px]">
          <div className="flex items-center gap-2">
            <span className={cx('h-[7px] w-[7px] flex-none rounded-full', s.link === 'connected' ? 'bg-ok' : ['foreign', 'forgotten', 'taken', 'busy', 'version', 'nokey'].includes(s.link) ? 'bg-danger' : 'bg-faint')} />
            <span className="min-w-0 flex-1" aria-live="polite">
              {linkText(s)}
            </span>
            {s.paired && (
              <Button size="sm" variant="ghost" onClick={() => void forget()}>
                {t('Forget device')}
              </Button>
            )}
          </div>
          {!s.paired &&
            s.link !== 'code' &&
            s.candidates.map((serial) => (
              <div key={serial} className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted">{serial}</span>
                <Button size="sm" onClick={() => pair(serial)}>
                  {t('Pair')}
                </Button>
              </div>
            ))}
          {s.link === 'code' && (
            <form
              className="flex items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault()
                void submit()
              }}
            >
              <input
                autoFocus
                aria-label={t('Code from the display')}
                placeholder={t('Code from the display')}
                inputMode="numeric"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                className="h-[30px] w-[190px] rounded-lg border border-line3 bg-surface px-2.5 text-[13px] tabular-nums outline-none focus:border-accent"
              />
              <Button size="sm" variant="primary" type="submit" disabled={code.length !== 6}>
                {t('Pair')}
              </Button>
              <Button size="sm" variant="ghost" type="button" onClick={() => void act('buddy.cancelPairing')}>
                {t('Cancel')}
              </Button>
            </form>
          )}
          {hint && (
            <span className="text-xs text-warn" role="alert">
              {hint}
            </span>
          )}
          {s.link === 'connected' && s.device && !s.device.mic && <span className="text-xs text-muted">{t('This device has no microphone. For speaking it uses the one of this Mac.')}</span>}
          {s.paired && <BuddyWireless status={s} />}
          {s.link === 'connected' && s.settings && <BuddyDeviceSettings settings={s.settings} power={s.power} />}
        </div>
      )}
    </div>
  )
}
