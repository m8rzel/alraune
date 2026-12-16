import { useEffect, useState } from 'react'
import type { Artifact, Project, Thread } from '@shared/types'
import { invoke, onUiEvent } from './api'

export interface ArtifactRow extends Artifact {
  project: Project | undefined
  thread: Thread | undefined
}

/** Artefakte aller Projekte (oder eines Projekts) samt Thread für die Quelle. */
export function useAllArtifacts(projects: Project[]): { rows: ArtifactRow[]; loaded: boolean; missing: boolean } {
  const [rows, setRows] = useState<ArtifactRow[]>([])
  const [loaded, setLoaded] = useState(false)
  const [missing, setMissing] = useState(false)
  const [tick, setTick] = useState(0)
  useEffect(() => onUiEvent((e) => e.type === 'message.created' && e.message.kind === 'artifact' && setTick((t) => t + 1)), [])
  const key = projects.map((p) => p.id).join(',')
  useEffect(() => {
    let alive = true
    Promise.all(
      projects.map(async (p) => {
        const [arts, threads] = await Promise.all([
          invoke('artifacts.list', p.id).catch((e) => {
            if (/No handler/.test(String(e))) setMissing(true)
            return [] as Artifact[]
          }),
          invoke('threads.list', p.id).catch(() => [] as Thread[])
        ])
        return arts.map((a) => ({ ...a, project: p, thread: threads.find((t) => t.id === a.threadId) }))
      })
    ).then((all) => {
      if (!alive) return
      setRows(all.flat().sort((a, b) => b.createdAt.localeCompare(a.createdAt)))
      setLoaded(true)
    })
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, tick])
  return { rows, loaded, missing }
}

export const KIND_TINT: Record<Artifact['kind'], { tint: string; ink: string; label: string }> = {
  html: { tint: '#F3F1EC', ink: '#1F1E1D', label: 'HTML' },
  markdown: { tint: '#EEF2FB', ink: '#3559B8', label: 'Docs' },
  image: { tint: '#E3F1EA', ink: '#2E6B4C', label: 'Bild' },
  file: { tint: '#FBEAE8', ink: '#A33A31', label: 'Datei' },
  link: { tint: '#EDEBF7', ink: '#5B46C2', label: 'Link' }
}
