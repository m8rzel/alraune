// Zustellung einer Nachricht, die während eines laufenden Thread-Laufs geschrieben wurde (meta.delivery an der
// Nutzer-Nachricht). Gemeinsam für Thread-Manager (setzt den Zustand) und Oberfläche (zeigt ihn unter der Nachricht).
import { t } from './i18n'

/**
 * - 'step': kommt nach dem laufenden Werkzeugschritt an (im Eingabestrom der CLI oder per Unterbrechen und Fortsetzen)
 * - 'end': kommt erst nach dem Ende des laufenden Zugs an (Harness kann während des Laufs nichts annehmen)
 * - 'delivered': bei der Harness angekommen
 * - 'dropped': nicht zugestellt, weil der Lauf gestoppt wurde
 */
export type DeliveryState = 'step' | 'end' | 'delivered' | 'dropped'

const STATES: readonly DeliveryState[] = ['step', 'end', 'delivered', 'dropped']

/** Zustand aus meta lesen; Nachrichten ohne Zustand (normal abgeschickt) zeigen nichts. */
export function deliveryOf(meta: Record<string, unknown> | null | undefined): DeliveryState | null {
  const v = meta?.delivery
  return typeof v === 'string' && (STATES as readonly string[]).includes(v) ? (v as DeliveryState) : null
}

/** Text unter der Nachricht. */
export function deliveryLabel(state: DeliveryState): string {
  switch (state) {
    case 'step':
      return t('Arrives after the current step')
    case 'end':
      return t('Arrives after the run ends')
    case 'delivered':
      return t('Delivered')
    case 'dropped':
      return t('Not delivered – run stopped')
  }
}

/** Wartet die Nachricht noch (für die Darstellung: ruhig pulsierender Punkt statt Haken)? */
export function deliveryPending(state: DeliveryState): boolean {
  return state === 'step' || state === 'end'
}

/** Zulässige Übergänge: einmal zugestellt oder verworfen bleibt es so (späte Rückmeldungen ändern nichts mehr). */
export function nextDelivery(cur: DeliveryState | null, next: DeliveryState): DeliveryState {
  if (cur === 'delivered' || cur === 'dropped') return cur
  return next
}
