// Dictation via expo-speech-recognition. The native module is missing in Expo Go – hence load defensively; null means:
// not available here (show a hint instead of crashing).
import { requireOptionalNativeModule } from 'expo'
import type { ExpoSpeechRecognitionModule as ModuleType } from 'expo-speech-recognition'

export type SpeechModule = typeof ModuleType

let cached: SpeechModule | null | undefined

export function speechModule(): SpeechModule | null {
  if (cached !== undefined) return cached
  // First check whether the native module is there: otherwise the package throws an error on load, which the
  // development view shows as a red crash even though it is caught
  if (!requireOptionalNativeModule('ExpoSpeechRecognition')) {
    cached = null
    return cached
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('expo-speech-recognition') as { ExpoSpeechRecognitionModule?: SpeechModule }
    cached = mod.ExpoSpeechRecognitionModule ?? null
  } catch {
    cached = null
  }
  return cached
}
