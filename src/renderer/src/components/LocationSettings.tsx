import { useState } from 'react'
import { Container, Laptop, Server } from 'lucide-react'
import type { Project } from '@shared/types'
import { Button } from './ui'
import { useApi } from '../lib/api'
import { CheckResultBadge } from './locations/CheckResultBadge'
import { describeLocation, splitLocation } from './locations/format'
import { LocationDialog } from './locations/LocationDialog'

/** Arbeitsort des Projekts (lokal, Docker, SSH) einsehen und ändern. */
export function LocationSettings({ project }: { project: Project }) {
  const [open, setOpen] = useState(false)
  const { kind } = splitLocation(project.location)
  const last = useApi('locations.lastCheck', kind === 'local' ? null : [project.id, project.location], (e) => e.type === 'project.updated' && e.projectId === project.id)
  const Icon = kind === 'docker' ? Container : kind === 'ssh' ? Server : Laptop
  return (
    <>
      <div className="flex items-center gap-2.5 border-t border-[#F0EEEA] px-4 py-2.5 text-[13px]">
        <Icon size={14} className="flex-none text-muted" />
        <b className="flex-none font-medium">Arbeitsort</b>
        <span className="min-w-0 truncate text-xs text-muted">{describeLocation(project.location)}</span>
        {last.data && <CheckResultBadge check={last.data} />}
        <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setOpen(true)}>
          Ändern
        </Button>
      </div>
      {open && (
        <LocationDialog
          project={project}
          onClose={() => {
            setOpen(false)
            last.reload()
          }}
        />
      )}
    </>
  )
}
