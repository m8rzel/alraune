// Diktat über expo-speech-recognition. Das native Modul fehlt in Expo Go – deshalb defensiv laden; null heißt:
// hier nicht verfügbar (Hinweis zeigen statt abstürzen).
import type { ExpoSpeechRecognitionModule as ModuleType } from 'expo-speech-recognition'

export type SpeechModule = typeof ModuleType

let cached: SpeechModule | null | undefined

export function speechModule(): SpeechModule | null {
  if (cached !== undefined) return cached
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('expo-speech-recognition') as { ExpoSpeechRecognitionModule?: SpeechModule }
    cached = mod.ExpoSpeechRecognitionModule ?? null
  } catch {
    cached = null
  }
  return cached
}
