// Calls for sharing, billing and organization: errors as plain-text toast; if the error points to an upgrade,
// the toast gets a way to Settings → Billing.
import { useCallback } from 'react'
import type { ApiArgs, ApiChannel, ApiResult } from '@shared/ipc'
import { friendlyError, invoke, useApi } from '../../lib/api'
import { useStore } from '../../lib/store'
import { toast } from '../../lib/toast'
import { isUpgradeError } from './shareModel'

export function reportShareError(err: unknown, openBilling: () => void): void {
  const msg = friendlyError(err)
  if (isUpgradeError(msg)) toast.withAction(msg, 'Abo ansehen', openBilling)
  else toast.error(msg)
}

/** Like act(): result or undefined on error */
export function useShareAct(): <K extends ApiChannel>(channel: K, ...args: ApiArgs<K>) => Promise<ApiResult<K> | undefined> {
  const s = useStore()
  const openSettings = s.openSettings
  return useCallback(
    async <K extends ApiChannel>(channel: K, ...args: ApiArgs<K>): Promise<ApiResult<K> | undefined> => {
      try {
        return await invoke(channel, ...args)
      } catch (err) {
        reportShareError(err, () => openSettings('billing'))
        return undefined
      }
    },
    [openSettings]
  )
}

/** Is storage & key set up? (sharing requires phase 'ready') */
export function useSyncReady(): { loaded: boolean; ready: boolean } {
  const st = useApi('sync.status', [], (e) => e.type === 'sync.updated')
  return { loaded: st.data !== undefined || st.error !== null, ready: st.data?.phase === 'ready' }
}

export const onShareEvent = (e: { type: string }) => e.type === 'share.updated' || e.type === 'sync.updated'
