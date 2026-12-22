// Changing without asking in live pages – purely functional, used in the main process (runtime/broker.ts) and in the UI.
// Two switches, both must allow it: the own setting (Settings › Live pages, default "Confirm changes every
// time") and – for projects of an organization – its policy "Connectors in live pages" with level 'auto'.
// So the policy can only make it stricter. After that, the checkbox in the consent dialog decides per page.

/** Levels of the org policy; 'auto' = read and change without confirmation per call (only the one-time consent per page) */
export type LiveConnectorMode = 'off' | 'read' | 'on' | 'auto'
export interface LiveConnectorPolicy {
  mode: LiveConnectorMode
  hosts: string[] | null
}

/** Own setting: 'confirm' = confirm every change (default), 'auto' = pages may change without asking */
export type LiveWriteSetting = 'confirm' | 'auto'
export const LIVE_WRITE_SETTING_KEY = 'runtime.liveWrites'

export function normalizeLiveWriteSetting(v: unknown): LiveWriteSetting {
  return v === 'auto' ? 'auto' : 'confirm'
}

/** May a page (with the checkbox ticked at consent) change without confirmation per call? org null = not an org project */
export function autoWritePermitted(org: Pick<LiveConnectorPolicy, 'mode'> | null, setting: LiveWriteSetting): boolean {
  return setting === 'auto' && (!org || org.mode === 'auto')
}
