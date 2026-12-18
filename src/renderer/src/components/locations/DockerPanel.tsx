import { useState } from 'react'
import { Download, Play, Plus, Trash2 } from 'lucide-react'
import { Button, Field, inputCls, Spinner } from '../ui'
import { act, run, useApi } from '../../lib/api'
import { toast } from '../../lib/toast'
import { Checkbox, Combobox, confirmDialog, Select } from '../controls'
import { BrandSvg } from '../HarnessLogo'

/**
 * Docker-Ort wählen: vorhandenen Container nehmen oder aus einem lokalen Image einen anlegen.
 * Images werden nur auf Klick auf „Image laden“ gezogen.
 */
export function DockerPanel({ projectId, value, onChange }: { projectId: string; value: string; onChange: (container: string) => void }) {
  const status = useApi('locations.dockerStatus', [])
  const containers = useApi('locations.dockerContainers', status.data?.available ? [] : null)
  const images = useApi('locations.dockerImages', status.data?.available ? [] : null)
  const [image, setImage] = useState('')
  // Standard aus: Login-Dateien nur auf ausdrücklichen Haken read-only einhängen
  const [mountLogins, setMountLogins] = useState(false)
  const loginMounts = useApi('locations.loginMounts', [])
  const [busy, setBusy] = useState<null | 'pull' | 'create' | 'start' | 'remove'>(null)

  if (status.loading && !status.data) return <div className="flex items-center gap-2 text-[13px] text-muted"><Spinner /> Docker wird gesucht …</div>
  if (!status.data?.available)
    return <div className="rounded-xl border border-line p-3 text-[13px] text-[#A33A31]">{status.data?.detail ?? status.error ?? 'Docker nicht gefunden'}</div>

  const selected = containers.data?.find((c) => c.name === value)
  const imageKnown = !!images.data?.some((i) => i.ref === image.trim())

  const pull = async () => {
    setBusy('pull')
    const r = await act('locations.dockerPull', image.trim())
    setBusy(null)
    if (r?.ok) {
      toast.success(`Image ${image.trim()} geladen`)
      images.reload()
    } else if (r) toast.error(r.detail)
  }
  const create = async () => {
    setBusy('create')
    const c = await act('locations.dockerCreate', projectId, image.trim(), { mountLogins })
    setBusy(null)
    if (c) {
      toast.success(`Container ${c.name} läuft`)
      containers.reload()
      onChange(c.name)
    }
  }
  const orphans = (containers.data ?? []).filter((c) => c.orphan)
  const removeOrphans = async () => {
    const ok = await confirmDialog(
      `${orphans.length === 1 ? 'Den Container' : `Die ${orphans.length} Container`} ${orphans.map((c) => c.name).join(', ')} entfernen? ${orphans.length === 1 ? 'Sein Projekt gibt' : 'Ihre Projekte gibt'} es nicht mehr. Eingebundene Ordner bleiben auf dem Mac, nur was im Container selbst geändert wurde, geht verloren.`,
      { title: 'Verwaiste Container entfernen', confirmLabel: 'Entfernen', danger: true }
    )
    if (!ok) return
    setBusy('remove')
    const gone: string[] = []
    for (const c of orphans) if (await run('locations.dockerRemove', c.name)) gone.push(c.name)
    const removed = gone.length
    setBusy(null)
    if (removed) toast.success(removed === 1 ? 'Container entfernt' : `${removed} Container entfernt`)
    if (gone.includes(value)) onChange('')
    containers.reload()
  }
  const start = async () => {
    setBusy('start')
    const ok = await run('locations.dockerStart', value)
    setBusy(null)
    if (ok) containers.reload()
  }

  return (
    <div className="flex flex-col gap-3">
      <span className="text-xs text-muted">
        Docker {status.data.version}
        {status.data.context ? ` · ${status.data.context}` : ''}
      </span>
      <Field label="Container" hint="Der Projektordner muss im Container unter demselben Pfad eingebunden sein.">
        <Select
          label="Container"
          value={value}
          onChange={onChange}
          placeholder="– Container wählen –"
          options={[
            { value: '', label: '– Container wählen –' },
            ...(containers.data ?? []).map((c) => ({
              value: c.name,
              label: c.name,
              icon: <BrandSvg id="docker" size={13} />,
              description: `${c.image} · ${c.running ? 'läuft' : 'gestoppt'}${c.leitstandProject === projectId ? ' · für dieses Projekt' : ''}`
            }))
          ]}
        />
      </Field>
      {orphans.length > 0 && (
        <div className="flex items-center gap-2 rounded-xl border border-line px-3 py-2 text-xs text-muted">
          <span className="flex-1">
            {orphans.length === 1 ? '1 Container gehört' : `${orphans.length} Container gehören`} zu gelöschten Projekten.
          </span>
          <Button size="sm" variant="ghost" onClick={removeOrphans} disabled={busy !== null}>
            {busy === 'remove' ? <Spinner /> : <Trash2 size={13} />} Entfernen
          </Button>
        </div>
      )}
      {selected && !selected.running && (
        <Button size="sm" className="self-start" onClick={start} disabled={busy !== null}>
          {busy === 'start' ? <Spinner /> : <Play size={13} />} Container starten
        </Button>
      )}
      <div className="flex flex-col gap-2 rounded-xl border border-[#F0EEEA] bg-[#FCFBF9] p-3">
        <Field label="Neuer Container aus Image" hint="Projektordner und Worktrees werden eingebunden. Die CLIs müssen im Image installiert und dort angemeldet sein.">
          <Combobox
            label="Image"
            placeholder="z. B. node:22-bookworm"
            value={image}
            onChange={setImage}
            suggestions={(images.data ?? []).map((i) => ({ value: i.ref, label: i.ref, description: i.size, icon: <BrandSvg id="docker" size={13} /> }))}
          />
        </Field>
        <label className="flex items-start gap-2 text-xs leading-normal text-[#4A4945]">
          <Checkbox className="mt-[2px]" checked={mountLogins} onChange={setMountLogins} testId="docker-mount-logins" />
          <span className="flex flex-col gap-1">
            <span>
              <b className="font-medium text-ink">Meine Logins read-only einhängen</b> – nur die Login-Dateien, schreibgeschützt, nie ins Image kopiert. Wer im Container
              arbeitet, kann damit in deinem Namen die CLIs nutzen.
            </span>
            {mountLogins &&
              loginMounts.data?.map((m) => (
                <span key={m.cli} className={m.exists ? 'font-mono text-[11px]' : 'text-[11px] text-muted'}>
                  {m.exists ? `${m.hostPath} → ${m.containerPath} (ro)` : `${m.cli}: ${m.note}`}
                </span>
              ))}
          </span>
        </label>
        <div className="flex gap-2">
          <Button size="sm" onClick={create} disabled={!imageKnown || busy !== null} title={imageKnown ? undefined : 'Image liegt nicht lokal vor'}>
            {busy === 'create' ? <Spinner /> : <Plus size={13} />} Container anlegen
          </Button>
          {image.trim() && !imageKnown && (
            <Button size="sm" variant="ghost" onClick={pull} disabled={busy !== null}>
              {busy === 'pull' ? <Spinner /> : <Download size={13} />} Image laden
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}
