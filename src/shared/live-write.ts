// Ändern ohne Nachfrage in Live-Seiten – rein funktional, im Hauptprozess (runtime/broker.ts) und in der Oberfläche genutzt.
// Zwei Schalter, beide müssen es erlauben: die eigene Einstellung (Einstellungen › Live-Seiten, Standard „jedes Mal
// bestätigen“) und – bei Projekten einer Organisation – deren Richtlinie „Connectors in Live-Seiten“ mit der Stufe 'auto'.
// Die Richtlinie kann es also nur strenger machen. Danach entscheidet je Seite das Häkchen im Zustimmungsdialog.

/** Stufen der Org-Richtlinie; 'auto' = lesen und ändern ohne Bestätigung je Aufruf (nur die einmalige Zustimmung je Seite) */
export type LiveConnectorMode = 'off' | 'read' | 'on' | 'auto'
export interface LiveConnectorPolicy {
  mode: LiveConnectorMode
  hosts: string[] | null
}

/** Eigene Einstellung: 'confirm' = jede Änderung bestätigen (Standard), 'auto' = Seiten dürfen ohne Nachfrage ändern */
export type LiveWriteSetting = 'confirm' | 'auto'
export const LIVE_WRITE_SETTING_KEY = 'runtime.liveWrites'

export function normalizeLiveWriteSetting(v: unknown): LiveWriteSetting {
  return v === 'auto' ? 'auto' : 'confirm'
}

/** Darf eine Seite (mit Häkchen bei der Zustimmung) ohne Bestätigung je Aufruf ändern? org null = kein Org-Projekt */
export function autoWritePermitted(org: Pick<LiveConnectorPolicy, 'mode'> | null, setting: LiveWriteSetting): boolean {
  return setting === 'auto' && (!org || org.mode === 'auto')
}
