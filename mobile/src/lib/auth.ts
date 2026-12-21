// Face ID (bzw. Code) vor Steuer-Aktionen: Stoppen, Starten, Entscheiden, Übertragen. In den Einstellungen abschaltbar.
import * as LocalAuthentication from 'expo-local-authentication'
import { t } from '@/i18n'

/** true = darf ausführen. Ohne eingerichtete Biometrie/Code wird nicht blockiert. */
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
