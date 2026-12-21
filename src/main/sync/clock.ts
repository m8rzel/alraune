// Uhr des Abgleichs. Geräte-Uhren gehen manchmal Stunden oder Tage falsch (Akku leer, Zeitzone, Hand verstellt) –
// „zuletzt gewinnt“ darf daran nicht scheitern: Zeitpunkte eines Datensatzes steigen deshalb je Datensatz immer an
// (eine neue Fassung liegt nie vor der, die dieses Gerät schon kennt), und Abläufe des Servers (Anmeldung über das
// Firmenkonto) werden über die Uhr des Servers gerechnet.
//
// Testschalter: in Test-Instanzen (LEITSTAND_TEST=1) verschiebt LEITSTAND_TEST_CLOCK_OFFSET_MS die Uhr des Abgleichs
// (Gerät geht vor/nach), ohne die Systemuhr anzufassen.
import { t, tn } from '@shared/i18n'

/** Zeitpunkte, die weiter als das in der Zukunft liegen, sind Unsinn (kaputte Uhr, Fälschung) und zählen als jetzt */
export const FUTURE_LIMIT_MS = 400 * 86_400_000

/** Ab dieser Abweichung zur Uhr des Servers weist die App auf die Uhrzeit hin */
export const CLOCK_SKEW_WARN_MS = 5 * 60_000

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/

export type Clock = () => number

/** Uhr des Abgleichs: Systemzeit, in Test-Instanzen um LEITSTAND_TEST_CLOCK_OFFSET_MS verschoben */
export function defaultClock(env: NodeJS.ProcessEnv = process.env): Clock {
  const raw = env.LEITSTAND_TEST === '1' ? Number(env.LEITSTAND_TEST_CLOCK_OFFSET_MS) : 0
  const offset = Number.isFinite(raw) ? raw : 0
  return offset ? () => Date.now() + offset : Date.now
}

/**
 * Zeitpunkt einer empfangenen Fassung: nur ISO-Zeitpunkte; Unsinn (mehr als FUTURE_LIMIT_MS voraus) zählt als jetzt.
 * Eine Uhr, die Stunden oder Tage vorgeht, bleibt erhalten – sonst verwürfe dieses Gerät später die Änderungen der
 * anderen (sie lägen scheinbar vor der schon bekannten Fassung).
 */
export function normalizeAt(at: unknown, now: number): string {
  const raw = typeof at === 'string' && ISO_RE.test(at) ? at : ''
  return raw > new Date(now + FUTURE_LIMIT_MS).toISOString() ? new Date(now).toISOString() : raw
}

/**
 * Zeitpunkt für eine neue eigene Fassung: jetzt, aber immer nach der Fassung, die dieses Gerät schon kennt (eigene oder
 * geholte). Geht die eigene Uhr nach, gewinnt die eigene Änderung trotzdem gegen das, was sie ersetzt.
 */
export function stampAfter(now: number, knownAt: string | null | undefined): string {
  const base = new Date(now).toISOString()
  if (!knownAt || !ISO_RE.test(knownAt) || knownAt < base) return base
  const next = Date.parse(knownAt) + 1
  // Obergrenze: nie weiter als FUTURE_LIMIT_MS voraus (sonst nähme ein anderes Gerät die Fassung nicht als Zeitpunkt)
  return new Date(Math.min(next, now + FUTURE_LIMIT_MS)).toISOString()
}

/** Abweichung der eigenen Uhr zum Server (ms, positiv: Gerät geht vor) aus dem Date-Kopf einer Antwort */
export function skewFromDateHeader(header: string | null, sentAt: number, receivedAt: number): number | null {
  if (!header) return null
  const server = Date.parse(header)
  if (!Number.isFinite(server)) return null
  // Date hat Sekunden-Auflösung: Mitte der Sekunde gegen die Mitte der Anfrage
  return Math.round((sentAt + receivedAt) / 2 - (server + 500))
}

/** Hinweis für Meldungen, wenn die Uhr spürbar falsch geht (sonst leer) */
export function clockHint(skewMs: number | null): string {
  if (skewMs === null || Math.abs(skewMs) < CLOCK_SKEW_WARN_MS) return ''
  const h = Math.abs(skewMs) / 3_600_000
  const amount = h >= 48 ? tn(Math.round(h / 24), '{count} day', '{count} days') : h >= 1.5 ? tn(Math.round(h), '{count} hour', '{count} hours') : tn(Math.max(5, Math.round(h * 60)), '{count} minute', '{count} minutes')
  return skewMs > 0
    ? t(" – this device's clock is about {amount} fast; please check the date and time", { amount })
    : t(" – this device's clock is about {amount} slow; please check the date and time", { amount })
}
