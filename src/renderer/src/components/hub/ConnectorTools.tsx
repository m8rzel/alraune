// Werkzeuge eines Connectors: Schalter je Werkzeug, Kennzeichen „schreibt“/„löscht“, geschätzte Kontextkosten,
// dazu die Harnesses, die den Connector bekommen. Abgeschaltete Werkzeuge sind überall gesperrt; bei HTTP-Connectors
// blendet der Proxy sie zusätzlich aus der Werkzeugliste aus (lokale stdio-Server zeigen sie weiter an).
import { useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import type { ConnectorView } from '@shared/api/hub'
import { HARNESS_IDS, HARNESS_LABELS } from '@shared/types'
import { Switch } from '../ui'
import { MenuButton } from '../Menu'
import { HarnessLogo } from '../HarnessLogo'
import { act } from '../../lib/api'
import { cx, tokenText } from '../../lib/format'
import { t } from '@shared/i18n'

export function ConnectorTools({ c, onChanged }: { c: ConnectorView; onChanged: () => void }) {
  const [open, setOpen] = useState(false)
  const off = new Set(c.disabledTools)
  const on = c.toolInfo.filter((x) => !off.has(x.name))
  const cost = on.reduce((n, x) => n + x.tokens, 0)
  const toggle = (name: string, enable: boolean) => {
    const next = new Set(off)
    if (enable) next.delete(name)
    else next.add(name)
    void act('hub.connectors.setDisabledTools', c.id, [...next]).then(onChanged)
  }
  const harnessOff = new Set(c.offHarnesses)
  const setHarness = (h: string, enable: boolean) => {
    const next = new Set(harnessOff)
    if (enable) next.delete(h)
    else next.add(h)
    void act('hub.connectors.setOffHarnesses', c.id, [...next]).then(onChanged)
  }
  const harnessText = harnessOff.size === 0 ? t('All harnesses') : t('{on} of {total} harnesses', { on: HARNESS_IDS.length - harnessOff.size, total: HARNESS_IDS.length })

  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
        {c.toolInfo.length > 0 && (
          <button type="button" aria-expanded={open} className="inline-flex items-center gap-1 hover:text-ink" onClick={() => setOpen(!open)}>
            {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            {t('{on} of {total} tools', { on: on.length, total: c.toolInfo.length })}{cost > 0 && ` · ${t('{tokens} context', { tokens: tokenText(cost) })}`}
          </button>
        )}
        <MenuButton
          label={t('Harnesses for {name}', { name: c.name })}
          placement="bottom-start"
          width={220}
          className="inline-flex items-center gap-1 hover:text-ink"
          items={() =>
            HARNESS_IDS.map((h) => ({
              id: h,
              label: HARNESS_LABELS[h],
              icon: <HarnessLogo harness={h} size={16} />,
              checked: !harnessOff.has(h),
              keepOpen: true,
              onSelect: () => setHarness(h, harnessOff.has(h))
            }))
          }
        >
          {harnessText} <ChevronDown size={11} />
        </MenuButton>
      </div>
      {open && (
        <ul className="m-0 mt-1 flex list-none flex-col rounded-[10px] border border-line-soft p-0" aria-label={t('Tools of {name}', { name: c.name })}>
          {c.toolInfo.map((tool) => {
            const enabled = !off.has(tool.name)
            return (
              <li key={tool.name} className="flex items-start gap-2.5 border-b border-line-soft px-3 py-2 last:border-b-0">
                <div className="pt-0.5">
                  <Switch checked={enabled} label={enabled ? t('Turn off {name}', { name: tool.name }) : t('Turn on {name}', { name: tool.name })} onChange={(v) => toggle(tool.name, v)} />
                </div>
                <div className={cx('flex min-w-0 flex-1 flex-col gap-0.5', !enabled && 'opacity-60')}>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-mono text-[12px] text-ink">{tool.name}</span>
                    {tool.destructive ? (
                      <span className="rounded-md bg-danger-bg px-1.5 text-[11px] text-danger" title={t('Can delete or overwrite')}>
                        {t('deletes')}
                      </span>
                    ) : tool.writes ? (
                      <span className="rounded-md bg-hover px-1.5 text-[11px] text-warn" title={t('Changes things outside (not read-only, according to the server)')}>
                        {t('writes')}
                      </span>
                    ) : (
                      <span className="rounded-md bg-hover px-1.5 text-[11px] text-text2">{t('reads')}</span>
                    )}
                    {tool.tokens > 0 && <span className="text-[11px] text-faint">{tokenText(tool.tokens)}</span>}
                  </div>
                  {tool.description && <span className="line-clamp-2 text-xs text-muted">{tool.description}</span>}
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
