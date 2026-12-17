import { BrandSvg } from '../HarnessLogo'
import { Field, inputCls } from '../ui'
import { useApi } from '../../lib/api'

/** SSH-Ziel wählen: Host aus ~/.ssh/config, Tailscale-Gerät oder frei eingetragen. */
export function SshPanel({ value, onChange }: { value: string; onChange: (host: string) => void }) {
  const hosts = useApi('locations.sshHosts', [])
  return (
    <div className="flex flex-col gap-3">
      <Field label="Host" hint="Anmeldung per vorhandenem SSH-Schlüssel (ohne Passwortabfrage). Der Projektordner liegt am Ziel unter demselben Pfad.">
        <input className={inputCls} list="leitstand-ssh-hosts" placeholder="z. B. mini" value={value} onChange={(e) => onChange(e.target.value.trim())} />
        <datalist id="leitstand-ssh-hosts">
          {hosts.data?.map((h) => (
            <option key={h.source + h.host} value={h.host}>
              {h.label}
              {h.online === false ? ' · offline' : ''}
            </option>
          ))}
        </datalist>
      </Field>
      {!!hosts.data?.length && (
        <div className="flex flex-wrap gap-1.5">
          {hosts.data.slice(0, 12).map((h) => (
            <button
              key={h.source + h.host}
              className={`rounded-md border px-2 py-0.5 text-xs ${value === h.host ? 'border-ink bg-ink text-white' : 'border-line text-[#4A4945] hover:bg-[#F7F6F3]'}`}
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
