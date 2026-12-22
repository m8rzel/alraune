import type { LocationCheck, RemoteHarnessStatus } from '@shared/api/locations'
import { HARNESS_LABELS } from '@shared/types'
import { Pill } from '../ui'
import { agoShort } from '../../lib/format'
import { PRODUCT_NAME } from '@shared/brand'
import { t } from '@shared/i18n'

const ok = { bg: 'var(--c-ok-bg)', fg: 'var(--c-ok)' }
const bad = { bg: 'var(--c-danger-bg2)', fg: 'var(--c-danger)' }
const neutral = { bg: 'var(--c-hover)', fg: 'var(--c-text2)' }

/** Result of the location check: reachable, CLIs at the location, working folder. */
export function CheckResult({ check }: { check: LocationCheck }) {
  const reach = check.reachable ? ok : bad
  const folder = check.folder === 'exists' ? ok : check.folder === 'missing' ? bad : neutral
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-line p-3 text-[13px]">
      <div className="flex flex-wrap items-center gap-1.5">
        <Pill {...reach}>{check.reachable ? t('Reachable') : t('Not reachable')}</Pill>
        {check.running === false && <Pill {...bad}>{t('Container stopped')}</Pill>}
        {check.reachable && (
          <Pill {...folder}>{check.folder === 'exists' ? (check.writable ? t('Folder present') : t('Folder present, read-only')) : check.folder === 'missing' ? t('Folder missing') : t('Folder unknown')}</Pill>
        )}
        {check.mounted === false && <Pill {...bad}>{t('Not mounted')}</Pill>}
        {check.logins && check.logins.length > 0 && <Pill {...neutral}>{t('Logins read-only: {logins}', { logins: check.logins.join(', ') })}</Pill>}
        {check.logins && check.logins.length === 0 && check.running && <Pill {...neutral}>{t('No logins')}</Pill>}
        <span className="ml-auto text-xs text-faint">{t('checked {time}', { time: agoShort(check.checkedAt) })}</span>
      </div>
      {check.reachable && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-muted">CLIs:</span>
          {check.clis.length ? (
            check.clis.map((c) => (
              <span key={c.id} title={c.path}>
                <Pill {...neutral}>{c.id}</Pill>
              </span>
            ))
          ) : (
            <span className="text-[#A33A31]">{t('none found')}</span>
          )}
          {check.os && <span className="ml-auto text-xs text-faint">{check.os}</span>}
        </div>
      )}
      {check.reachable && check.harnesses && check.harnesses.length > 0 && <RemoteHarnessList list={check.harnesses} />}
      <span className="selectable font-mono text-xs text-muted">{check.folderPath}</span>
      {check.detail && <span className="leading-normal text-[#A33A31]">{check.detail}</span>}
      {check.reachable && check.clis.length > 0 && !check.harnesses && (
        <span className="text-xs leading-normal text-muted">{t('The CLIs must be signed in at the location itself – {product} copies no logins.', { product: PRODUCT_NAME })}</span>
      )}
    </div>
  )
}

/** Harnesses at the SSH target: installed, version, signed in (checked read-only). */
export function RemoteHarnessList({ list }: { list: RemoteHarnessStatus[] }) {
  return (
    <div className="flex flex-col gap-1" data-testid="remote-harnesses">
      <span className="text-xs text-muted">{t('Harnesses on the target')}</span>
      {list.map((h) => {
        const tone = !h.installed ? neutral : h.loggedIn === false ? bad : h.loggedIn ? ok : neutral
        const state = !h.installed ? t('not installed') : h.loggedIn === false ? t('not signed in') : h.loggedIn ? t('signed in') : t('sign-in unknown')
        return (
          <div key={h.harness} className="flex flex-wrap items-center gap-1.5 text-[12.5px]">
            <span className="w-[92px] text-ink2">{HARNESS_LABELS[h.harness]}</span>
            <Pill {...tone}>{state}</Pill>
            {h.version && <span className="font-mono text-[11.5px] text-muted">{h.version}</span>}
            {h.detail && h.installed && <span className="basis-full pl-[98px] text-xs leading-snug text-muted">{h.detail}</span>}
          </div>
        )
      })}
      <span className="text-xs leading-normal text-muted">{t('You have to sign in on the target yourself – {product} never triggers a login there.', { product: PRODUCT_NAME })}</span>
    </div>
  )
}
