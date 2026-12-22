// Small JSON files in the app's documents folder, read and written synchronously: for things that must survive
// a crash (the last error, half-written messages). On the web and on any error they simply do nothing.
import { Platform } from 'react-native'
import { File, Paths } from 'expo-file-system'

function file(name: string): File | null {
  if (Platform.OS === 'web') return null
  try {
    return new File(Paths.document, name)
  } catch {
    return null
  }
}

export function readJsonSync<T>(name: string): T | null {
  try {
    const f = file(name)
    if (!f?.exists) return null
    return JSON.parse(f.textSync()) as T
  } catch {
    return null
  }
}

export function writeJsonSync(name: string, value: unknown): void {
  try {
    const f = file(name)
    if (!f) return
    if (value === null) {
      if (f.exists) f.delete()
      return
    }
    f.writeSync(JSON.stringify(value))
  } catch {
    // Lost is lost – never crash because of the safety net itself
  }
}
