// Face ID (or passcode) before control actions: stop, start, decide, transfer. Can be turned off in the settings.
import * as LocalAuthentication from 'expo-local-authentication'
import { t } from '@/i18n'

/** true = may run. Without biometrics/passcode set up, nothing is blocked. */
export async function confirmWithBiometrics(reason: string, enabled: boolean): Promise<boolean> {
  if (!enabled) return true
  try {
    const [hasHw, enrolled] = await Promise.all([LocalAuthentication.hasHardwareAsync(), LocalAuthentication.isEnrolledAsync()])
    if (!hasHw || !enrolled) return true
    const res = await LocalAuthentication.authenticateAsync({ promptMessage: reason, cancelLabel: t('Cancel'), fallbackLabel: t('Enter passcode') })
    return res.success
  } catch {
    return false
  }
}
