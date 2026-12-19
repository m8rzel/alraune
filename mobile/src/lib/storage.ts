// Ablage auf dem Gerät: SecureStore (Schlüsselbund) auf iOS/Android, localStorage im Web.
import { Platform } from 'react-native'
import * as SecureStore from 'expo-secure-store'

export async function readJson<T>(key: string, fallback: T): Promise<T> {
  try {
    const raw = Platform.OS === 'web' ? globalThis.localStorage?.getItem(key) ?? null : await SecureStore.getItemAsync(key)
    return raw ? ({ ...fallbackShape(fallback), ...JSON.parse(raw) } as T) : fallback
  } catch {
    return fallback
  }
}

export async function writeJson(key: string, value: unknown): Promise<void> {
  const raw = JSON.stringify(value)
  if (Platform.OS === 'web') globalThis.localStorage?.setItem(key, raw)
  else await SecureStore.setItemAsync(key, raw)
}

// Objekte mit Standardwerten auffüllen (neue Einstellungen in älteren Ständen); Listen unverändert.
function fallbackShape<T>(fallback: T): object {
  return fallback && typeof fallback === 'object' && !Array.isArray(fallback) ? fallback : {}
}

export async function readList<T>(key: string): Promise<T[]> {
  try {
    const raw = Platform.OS === 'web' ? globalThis.localStorage?.getItem(key) ?? null : await SecureStore.getItemAsync(key)
    const v: unknown = raw ? JSON.parse(raw) : []
    return Array.isArray(v) ? (v as T[]) : []
  } catch {
    return []
  }
}
