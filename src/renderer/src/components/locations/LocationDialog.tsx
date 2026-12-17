import type React from 'react'
import { useState } from 'react'
import { Laptop, Server } from 'lucide-react'
import type { LocationCheck, LocationKind } from '@shared/api/locations'
import type { Project } from '@shared/types'
import { BrandSvg } from '../HarnessLogo'
import { Button, Modal, Spinner } from '../ui'
import { act } from '../../lib/api'
import { cx } from '../../lib/format'
import { toast } from '../../lib/toast'
import { CheckResult } from './CheckResult'
import { DockerPanel } from './DockerPanel'
import { joinLocation, splitLocation } from './format'
import { SshPanel } from './SshPanel'

const DockerIcon = ({ size }: { size?: number }) => <BrandSvg id="docker" size={size ?? 14} />
const KINDS: { id: LocationKind; label: string; icon: React.ComponentType<{ size?: number }> }[] = [
  { id: 'local', label: 'Lokal', icon: Laptop },
  { id: 'docker', label: 'Docker', icon: DockerIcon },
  { id: 'ssh', label: 'SSH', icon: Server }
]

/** Arbeitsort des Projekts wählen, prüfen und speichern. */
export function LocationDialog({ project, onClose }: { project: Project; onClose: () => void }) {
  const initial = splitLocation(project.location)
  const [kind, setKind] = useState<LocationKind>(initial.kind)
  const [targets, setTargets] = useState<Record<LocationKind, string>>({ local: '', docker: initial.kind === 'docker' ? initial.target : '', ssh: initial.kind === 'ssh' ? initial.target : '' })
  const [check, setCheck] = useState<LocationCheck | null>(null)
  const [busy, setBusy] = useState<null | 'check' | 'folder' | 'save'>(null)

  const target = targets[kind]
  const location = joinLocation(kind, target)
  const complete = kind === 'local' || target.length > 0
  const setTarget = (v: string) => {
    setTargets((t) => ({ ...t, [kind]: v }))
    setCheck(null)
  }

  const runCheck = async () => {
    setBusy('check')
    setCheck((await act('locations.check', project.id, location)) ?? null)
    setBusy(null)
  }
  const createFolder = async () => {
    setBusy('folder')
    const r = await act('locations.ensureFolder', project.id, location)
    if (r) setCheck(r)
    setBusy(null)
  }
  const save = async () => {
    setBusy('save')
    const p = await act('locations.set', project.id, location)
    setBusy(null)
    if (p) {
      toast.success('Arbeitsort gespeichert')
      onClose()
    }
  }

  return (
    <Modal
      title="Arbeitsort"
      onClose={onClose}
      width={520}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Abbrechen
          </Button>
          <Button onClick={runCheck} disabled={!complete || busy !== null}>
            {busy === 'check' && <Spinner />} Prüfen
          </Button>
          <Button variant="primary" onClick={save} disabled={!complete || busy !== null || location === project.location}>
            Speichern
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <p className="m-0 text-[13px] leading-normal text-muted">
          Wo die Threads dieses Projekts laufen. Docker und SSH führen die CLI dort aus; der Projektordner muss dort unter demselben Pfad liegen.
        </p>
        <div className="flex gap-1 rounded-[10px] bg-[#F3F1EC] p-1" role="tablist">
          {KINDS.map((k) => (
            <button
              key={k.id}
              role="tab"
              aria-selected={kind === k.id}
              className={cx('flex flex-1 items-center justify-center gap-1.5 rounded-lg py-1.5 text-[13px] font-medium', kind === k.id ? 'bg-white text-ink shadow-sm' : 'text-muted hover:text-ink')}
              onClick={() => {
                setKind(k.id)
                setCheck(null)
              }}
            >
              <k.icon size={14} /> {k.label}
            </button>
          ))}
        </div>
        {kind === 'local' && <p className="m-0 text-[13px] text-muted">Threads laufen auf diesem Mac, jeder in einem eigenen Git-Worktree.</p>}
        {kind === 'docker' && <DockerPanel projectId={project.id} value={target} onChange={setTarget} />}
        {kind === 'ssh' && <SshPanel value={target} onChange={setTarget} />}
        {check && <CheckResult check={check} />}
        {check && kind === 'ssh' && check.reachable && check.folder === 'missing' && (
          <Button size="sm" className="self-start" onClick={createFolder} disabled={busy !== null}>
            {busy === 'folder' && <Spinner />} Ordner am Ziel anlegen
          </Button>
        )}
      </div>
    </Modal>
  )
}
