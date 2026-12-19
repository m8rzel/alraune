// Zustellstand unter einer Nachricht, die während eines Laufs geschrieben wurde: ruhig, eine Zeile, Theme-Farben.
import { Check, CircleSlash } from 'lucide-react'
import { type DeliveryState, deliveryLabel, deliveryOf, deliveryPending } from '@shared/delivery'

export function DeliveryNote({ meta }: { meta: Record<string, unknown> | null | undefined }) {
  const state: DeliveryState | null = deliveryOf(meta)
  if (!state) return null
  const pending = deliveryPending(state)
  return (
    <span className="flex items-center gap-1 text-xs text-faint" role="status" aria-live="polite" data-delivery={state}>
      {pending ? (
        <span className="mx-[3px] h-1.5 w-1.5 flex-none animate-pulse rounded-full bg-accent" aria-hidden />
      ) : state === 'delivered' ? (
        <Check size={12} aria-hidden />
      ) : (
        <CircleSlash size={12} aria-hidden />
      )}
      {deliveryLabel(state)}
    </span>
  )
}
