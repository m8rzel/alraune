// Delivery of a message written during a running thread run (meta.delivery on the
// user message). Shared by the thread manager (sets the state) and the UI (shows it below the message).
import { t } from './i18n'

/**
 * - 'step': arrives after the current tool step (in the CLI's input stream or by interrupting and resuming)
 * - 'end': arrives only after the end of the current turn (the harness cannot accept anything during the run)
 * - 'delivered': arrived at the harness
 * - 'dropped': not delivered because the run was stopped
 */
export type DeliveryState = 'step' | 'end' | 'delivered' | 'dropped'

const STATES: readonly DeliveryState[] = ['step', 'end', 'delivered', 'dropped']

/** Read the state from meta; messages without a state (sent normally) show nothing. */
export function deliveryOf(meta: Record<string, unknown> | null | undefined): DeliveryState | null {
  const v = meta?.delivery
  return typeof v === 'string' && (STATES as readonly string[]).includes(v) ? (v as DeliveryState) : null
}

/** Text below the message. */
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

/** Is the message still waiting (for display: calmly pulsing dot instead of a check mark)? */
export function deliveryPending(state: DeliveryState): boolean {
  return state === 'step' || state === 'end'
}

/** Allowed transitions: once delivered or dropped it stays that way (late feedback no longer changes anything). */
export function nextDelivery(cur: DeliveryState | null, next: DeliveryState): DeliveryState {
  if (cur === 'delivered' || cur === 'dropped') return cur
  return next
}
