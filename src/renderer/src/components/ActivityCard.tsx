import type { AppControlActivityMeta, BrowserActivityMeta } from '@shared/api/browser'
import type { Message } from '@shared/types'
import { AppControlCard } from './browser/AppControlCard'
import { BrowserActivityCard } from './browser/BrowserActivityCard'

/** Aktivitätskarte im Thread (z. B. Browser-Schritt mit Seite und Vorschaubild). */
export function ActivityCard({ message }: { message: Message }) {
  const kind = message.meta?.activity
  if (kind === 'browser') return <BrowserActivityCard meta={message.meta as unknown as BrowserActivityMeta} />
  if (kind === 'app') return <AppControlCard meta={message.meta as unknown as AppControlActivityMeta} />
  return <div className="text-[13px] text-muted">{message.content}</div>
}
