// Netzstatus des Rechners für verständliche Meldungen. Fragt nur das Betriebssystem (net.isOnline), schickt nichts ins Netz.
// net.isOnline() ist false nur, wenn sicher keine Verbindung besteht – „true“ heißt nicht, dass jeder Dienst erreichbar ist.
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

/** Nur für Tests. */
export function setOnlineProbe(fn: (() => boolean) | null): void {
  probe = fn ?? osProbe
}

/** Fehler eines lokalen Laufs, während der Rechner offline ist: Ursache voranstellen, Originaltext bleibt dahinter. */
export function offlineRunError(label: string, message: string): string {
  return `${t('No internet connection – {label} cannot reach its provider. Send the message again once you are back online.', { label })}\n\n${message}`
}
