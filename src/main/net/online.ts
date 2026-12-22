// Network status of the computer for understandable messages. Only asks the operating system (net.isOnline), sends nothing to the network.
// net.isOnline() is false only when there is definitely no connection – "true" does not mean every service is reachable.
import { net } from 'electron'
import { t } from '@shared/i18n'

const osProbe = (): boolean => {
  try {
    return net?.isOnline?.() ?? true
  } catch {
    return true
  }
}
let probe: () => boolean = osProbe

export const isOnline = (): boolean => probe()

/** For tests only. */
export function setOnlineProbe(fn: (() => boolean) | null): void {
  probe = fn ?? osProbe
}

/** Error of a local run while the computer is offline: prepend the cause, the original text stays behind it. */
export function offlineRunError(label: string, message: string): string {
  return `${t('No internet connection – {label} cannot reach its provider. Send the message again once you are back online.', { label })}\n\n${message}`
}
