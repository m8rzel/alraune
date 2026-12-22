import { BrandSvg } from '../HarnessLogo'
import { Field } from '../ui'
import { Combobox } from '../controls'
import { useApi } from '../../lib/api'
import { t } from '@shared/i18n'

/** Choose an SSH target: host from ~/.ssh/config, Tailscale device or entered freely. */
export function SshPanel({ value, onChange }: { value: string; onChange: (host: string) => void }) {
  const hosts = useApi('locations.sshHosts', [])
  return (
    <div className="flex flex-col gap-3">
      <Field label="Host" hint={t('Signs in with an existing SSH key (no password prompt). The project folder sits at the same path on the target.')}>
        <Combobox
          label="Host"
          placeholder={t('e.g. mini')}
          value={value}
          onChange={(v) => onChange(v.trim())}
          suggestions={(hosts.data ?? []).map((h) => ({
            value: h.host,
            label: h.label,
            description: `${h.source === 'tailscale' ? 'Tailscale' : '~/.ssh/config'}${h.online === false ? ' · offline' : ''}`,
            icon: h.source === 'tailscale' ? <BrandSvg id="tailscale" size={12} className="fill-current" /> : undefined
          }))}
        />
      </Field>
      {!!hosts.data?.length && (
        <div className="flex flex-wrap gap-1.5">
          {hosts.data.slice(0, 12).map((h) => (
            <button
              key={h.source + h.host}
              className={`rounded-md border px-2 py-0.5 text-xs ${value === h.host ? 'border-ink bg-ink text-white' : 'border-line text-[#4A4945] hover:bg-hover'}`}
              onClick={() => onChange(h.host)}
              title={h.source === 'tailscale' ? `Tailscale${h.os ? ' · ' + h.os : ''}` : '~/.ssh/config'}
            >
              {h.source === 'tailscale' && <BrandSvg id="tailscale" size={11} className="mr-1 inline-block fill-current align-[-1px]" />}
              {h.source === 'tailscale' ? h.label.replace(' (Tailscale)', '') : h.host}
              {h.online === false ? ' ·  offline' : ''}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
