// Settings of the connected desk buddy. The device keeps them; this only shows what it reports and asks it for changes.
import { BUDDY_OFF_CHOICES, type BuddyPower, type BuddySettings } from '@shared/api/buddy'
import { t } from '@shared/i18n'
import { act } from '../../lib/api'
import { Select } from '../controls'
import { Button, Switch } from '../ui'

/** Steps of ten as on the display, plus the current value if it lies in between. */
const steps = (from: number, current: number): { value: string; label: string }[] =>
  [...new Set([...Array.from({ length: (100 - from) / 10 + 1 }, (_, i) => from + i * 10), current])].sort((a, b) => a - b).map((n) => ({ value: String(n), label: `${n} %` }))
const HALF_HOURS = Array.from({ length: 48 }, (_, i) => ({ value: String(i), label: `${String(Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}` }))

function powerText(p: BuddyPower): string | null {
  if (p.battery === false) return t('No battery found')
  if (p.percent !== null) return t('Battery {n} %', { n: p.percent })
  if (p.battery && p.usb) return t('Battery found. Its level shows once the cable is out.')
  return null
}

export function BuddyDeviceSettings({ settings: s, power }: { settings: BuddySettings; power: BuddyPower | null }) {
  const set = (change: Partial<BuddySettings>): void => void act('buddy.set', change)
  const toggle = (key: 'mute' | 'tq' | 'td' | 'te' | 'quiet' | 'cable', label: string) => (
    <div className="flex items-center gap-2">
      <span className="min-w-0 flex-1">{label}</span>
      <Switch label={label} checked={s[key]} onChange={(on) => set({ [key]: on })} />
    </div>
  )
  const choice = (key: 'vol' | 'bright' | 'off' | 'qf' | 'qt', label: string, options: { value: string; label: string }[]) => (
    <div className="flex items-center gap-2">
      <span className="min-w-0 flex-1">{label}</span>
      <div className="w-[180px] flex-none">
        <Select size="sm" label={label} value={String(s[key])} onChange={(v) => set({ [key]: Number(v) })} options={options} />
      </div>
    </div>
  )
  const text = power && powerText(power)
  return (
    <div className="flex flex-col gap-2 border-t border-line pt-2.5" data-testid="buddy-device-settings">
      {choice('vol', t('Volume'), steps(0, s.vol))}
      {toggle('mute', t('Mute'))}
      {toggle('tq', t('Tone for a new question'))}
      {toggle('td', t('Tone when a thread is done'))}
      {toggle('te', t('Tone when a thread fails'))}
      {toggle('quiet', t('Quiet hours'))}
      {s.quiet && choice('qf', t('Quiet from'), HALF_HOURS)}
      {s.quiet && choice('qt', t('Quiet until'), HALF_HOURS)}
      {choice('bright', t('Brightness'), steps(10, s.bright))}
      {choice(
        'off',
        t('Display off after'),
        BUDDY_OFF_CHOICES.map((n) => ({ value: String(n), label: n ? t('{n} min', { n }) : t('Never') }))
      )}
      {toggle('cable', t('Stay on while the cable is in'))}
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1">{t('Language of the display')}</span>
        <div className="w-[180px] flex-none">
          <Select<BuddySettings['lang']>
            size="sm"
            label={t('Language of the display')}
            value={s.lang}
            onChange={(lang) => set({ lang })}
            options={[
              { value: 'mac', label: t('As on this Mac') },
              { value: 'de', label: 'Deutsch' },
              { value: 'en', label: 'English' }
            ]}
          />
        </div>
      </div>
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 text-xs text-muted">{[text, t('The same settings are on the display, behind the gear.')].filter(Boolean).join(' · ')}</span>
        <Button size="sm" disabled={s.mute || !s.vol} onClick={() => void act('buddy.testTone')}>
          {t('Play a test tone')}
        </Button>
      </div>
    </div>
  )
}
