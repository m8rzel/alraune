import { useEffect, useState } from 'react'
import type { Artifact, Project, Thread } from '@shared/types'
import { invoke, onUiEvent } from './api'
import { ld } from './format'
import { t } from '@shared/i18n'

export interface ArtifactRow extends Artifact {
  project: Project | undefined
  thread: Thread | undefined
}

/** Artifacts of all projects (or one project) together with the thread for the source. */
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

// Labels are getters so they follow the app language (t() must not run at import time).
export const KIND_TINT: Record<Artifact['kind'], { tint: string; ink: string; label: string }> = {
  html: { tint: 'var(--c-hover)', ink: 'var(--c-ink)', label: 'HTML' },
  markdown: {
    tint: ld('#EEF2FB', 'rgba(138,168,240,0.14)'),
    ink: ld('#3559B8', '#9DB6F2'),
    get label() {
      return t('Docs')
    }
  },
  image: {
    tint: ld('#E3F1EA', 'rgba(124,195,154,0.14)'),
    ink: ld('#2E6B4C', '#8FD0AB'),
    get label() {
      return t('Image')
    }
  },
  file: {
    tint: ld('#FBEAE8', 'rgba(229,134,122,0.14)'),
    ink: ld('#A33A31', '#E5867A'),
    get label() {
      return t('File', undefined, 'kind')
    }
  },
  link: {
    tint: ld('#EDEBF7', 'rgba(167,150,240,0.14)'),
    ink: ld('#5B46C2', '#B5A8F2'),
    get label() {
      return t('Link')
    }
  }
}
