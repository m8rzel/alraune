// Steuer-Aktion ausführen: optional erst Face ID, Fehler als Hinweis anzeigen (Meldung des Macs auf Deutsch).
import { useCallback } from 'react'
import { Alert } from 'react-native'
import { errorText } from '@/api/transport'
import { useSettings } from '@/state/settings'
import { confirmWithBiometrics } from './auth'

export function useAction() {
  const { settings } = useSettings()
  return useCallback(
    async (fn: () => Promise<unknown>, opts?: { confirm?: string; errorTitle?: string }): Promise<boolean> => {
      if (opts?.confirm) {
        const ok = await confirmWithBiometrics(opts.confirm, settings.faceId)
        if (!ok) return false
      }
      try {
        await fn()
        return true
      } catch (err) {
        Alert.alert(opts?.errorTitle ?? 'Hat nicht geklappt', errorText(err))
        return false
      }
    },
    [settings.faceId]
  )
}
