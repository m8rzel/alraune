import type { AppControlActivityMeta, BrowserActivityMeta } from '@shared/api/browser'
import type { SimActivityMeta } from '@shared/api/simulator'
import type { Message } from '@shared/types'
import { AppControlCard } from './browser/AppControlCard'
import { BrowserActivityCard } from './browser/BrowserActivityCard'
import { SimulatorActivityCard } from './simulator/SimulatorActivityCard'

/** Aktivitätskarte im Thread (z. B. Browser-Schritt mit Seite und Vorschaubild). */
export function ActivityCard({ message }: { message: Message }) {
  const kind = message.meta?.activity
  if (kind === 'browser') return <BrowserActivityCard meta={message.meta as unknown as BrowserActivityMeta} />
  if (kind === 'app') return <AppControlCard meta={message.meta as unknown as AppControlActivityMeta} />
  if (kind === 'simulator') return <SimulatorActivityCard meta={message.meta as unknown as SimActivityMeta} />
  return <div className="text-[13px] text-muted">{message.content}</div>
}
