// Dezentes Teilen-Symbol an Projektzeilen (Seitenleiste, Projektliste): Personen-Symbol in gedämpfter Farbe, Tooltip
// „Geteilt mit …“ / „Geteilt von …“ / „Organisation …“. Alle Zeilen teilen sich EINEN Abruf von share.badges.
import { useEffect, useState } from 'react'
import { Building2, Users } from 'lucide-react'
import type { ShareBadge } from '@shared/api/share'
import { shareBadgeText } from '@shared/share-badge'
import { invoke, onUiEvent } from '../../lib/api'
import { cx } from '../../lib/format'
import { onShareEvent } from './shareApi'

type Badges = Record<string, ShareBadge>
let current: Badges = {}
const subscribers = new Set<(b: Badges) => void>()
let loading: Promise<void> | null = null
let again = false
let offEvents: (() => void) | null = null
let timer: ReturnType<typeof setTimeout> | null = null

function load(): void {
  if (loading) {
    again = true
    return
  }
  loading = invoke('share.badges')
    .then((b) => {
      current = b ?? {}
      subscribers.forEach((f) => f(current))
    })
    .catch(() => undefined)
    .finally(() => {
      loading = null
      if (again) {
        again = false
        load()
      }
    })
}

/** Teilen-Symbole aller Projekte; lädt beim ersten Nutzer und bei share.updated / sync.updated neu */
export function useShareBadges(): Badges {
  const [badges, setBadges] = useState<Badges>(current)
  useEffect(() => {
    subscribers.add(setBadges)
    if (subscribers.size === 1) {
      load()
      offEvents = onUiEvent((e) => {
        if (!onShareEvent(e)) return
        if (timer) clearTimeout(timer)
        timer = setTimeout(load, 150)
      })
    } else setBadges(current)
    return () => {
      subscribers.delete(setBadges)
      if (!subscribers.size) {
        offEvents?.()
        offEvents = null
      }
    }
  }, [])
  return badges
}

export function ShareMark({ badge, size = 13, className }: { badge: ShareBadge | undefined; size?: number; className?: string }) {
  if (!badge) return null
  const text = shareBadgeText(badge)
  const Icon = badge.kind === 'org' ? Building2 : Users
  return (
    <span title={text} aria-label={text} role="img" data-testid="share-mark" data-share-kind={badge.kind} className={cx('flex flex-none items-center text-faint', className)}>
      <Icon size={size} strokeWidth={1.8} />
    </span>
  )
}
