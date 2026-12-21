import { useState } from 'react'
import { Download, Play, Plus, Trash2 } from 'lucide-react'
import { Button, Field, inputCls, Spinner } from '../ui'
import { act, run, useApi } from '../../lib/api'
import { toast } from '../../lib/toast'
import { Checkbox, Combobox, confirmDialog, Select } from '../controls'
import { BrandSvg } from '../HarnessLogo'
import { t, tn } from '@shared/i18n'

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

  if (status.loading && !status.data) return <div className="flex items-center gap-2 text-[13px] text-muted"><Spinner /> {t('Looking for Docker …')}</div>
  if (!status.data?.available)
    return <div className="rounded-xl border border-line p-3 text-[13px] text-[#A33A31]">{status.data?.detail ?? status.error ?? t('Docker not found')}</div>

  const selected = containers.data?.find((c) => c.name === value)
  const imageKnown = !!images.data?.some((i) => i.ref === image.trim())

  const pull = async () => {
    setBusy('pull')
    const r = await act('locations.dockerPull', image.trim())
    setBusy(null)
    if (r?.ok) {
      toast.success(t('Image {image} pulled', { image: image.trim() }))
      images.reload()
    } else if (r) toast.error(r.detail)
  }
  const create = async () => {
    setBusy('create')
    const c = await act('locations.dockerCreate', projectId, image.trim(), { mountLogins })
    setBusy(null)
    if (c) {
      toast.success(t('Container {name} is running', { name: c.name }))
      containers.reload()
      onChange(c.name)
    }
  }
  const orphans = (containers.data ?? []).filter((c) => c.orphan)
  const removeOrphans = async () => {
    const ok = await confirmDialog(
      tn(
        orphans.length,
        'Remove the container {names}? Its project no longer exists. Mounted folders stay on the Mac, only what was changed inside the container itself is lost.',
        'Remove the {count} containers {names}? Their projects no longer exist. Mounted folders stay on the Mac, only what was changed inside the container itself is lost.',
        { names: orphans.map((c) => c.name).join(', ') }
      ),
      { title: t('Remove orphaned containers'), confirmLabel: t('Remove'), danger: true }
    )
    if (!ok) return
    setBusy('remove')
    const gone: string[] = []
    for (const c of orphans) if (await run('locations.dockerRemove', c.name)) gone.push(c.name)
    const removed = gone.length
    setBusy(null)
    if (removed) toast.success(tn(removed, 'Container removed', '{count} containers removed'))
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
      <Field label="Container" hint={t('The project folder must be mounted in the container at the same path.')}>
        <Select
          label="Container"
          value={value}
          onChange={onChange}
          placeholder={t('– Choose container –')}
          options={[
            { value: '', label: t('– Choose container –') },
            ...(containers.data ?? []).map((c) => ({
              value: c.name,
              label: c.name,
              icon: <BrandSvg id="docker" size={13} />,
              description: `${c.image} · ${c.running ? t('running') : t('stopped')}${c.leitstandProject === projectId ? ` · ${t('for this project')}` : ''}`
            }))
          ]}
        />
      </Field>
      {orphans.length > 0 && (
        <div className="flex items-center gap-2 rounded-xl border border-line px-3 py-2 text-xs text-muted">
          <span className="flex-1">
            {tn(orphans.length, '{count} container belongs to deleted projects.', '{count} containers belong to deleted projects.')}
          </span>
          <Button size="sm" variant="ghost" onClick={removeOrphans} disabled={busy !== null}>
            {busy === 'remove' ? <Spinner /> : <Trash2 size={13} />} {t('Remove')}
          </Button>
        </div>
      )}
      {selected && !selected.running && (
        <Button size="sm" className="self-start" onClick={start} disabled={busy !== null}>
          {busy === 'start' ? <Spinner /> : <Play size={13} />} {t('Start container')}
        </Button>
      )}
      <div className="flex flex-col gap-2 rounded-xl border border-[#F0EEEA] bg-[#FCFBF9] p-3">
        <Field label={t('New container from image')} hint={t('The project folder and worktrees are mounted. The CLIs must be installed and signed in inside the image.')}>
          <Combobox
            label="Image"
            placeholder={t('e.g. node:22-bookworm')}
            value={image}
            onChange={setImage}
            suggestions={(images.data ?? []).map((i) => ({ value: i.ref, label: i.ref, description: i.size, icon: <BrandSvg id="docker" size={13} /> }))}
          />
        </Field>
        <label className="flex items-start gap-2 text-xs leading-normal text-[#4A4945]">
          <Checkbox className="mt-[2px]" checked={mountLogins} onChange={setMountLogins} testId="docker-mount-logins" />
          <span className="flex flex-col gap-1">
            <span>
              <b className="font-medium text-ink">{t('Mount my logins read-only')}</b> {t('– only the login files, write-protected, never copied into the image. Anyone working in the container can use the CLIs in your name.')}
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
          <Button size="sm" onClick={create} disabled={!imageKnown || busy !== null} title={imageKnown ? undefined : t('Image is not available locally')}>
            {busy === 'create' ? <Spinner /> : <Plus size={13} />} {t('Create container')}
          </Button>
          {image.trim() && !imageKnown && (
            <Button size="sm" variant="ghost" onClick={pull} disabled={busy !== null}>
              {busy === 'pull' ? <Spinner /> : <Download size={13} />} {t('Pull image')}
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}
