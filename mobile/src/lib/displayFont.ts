// The app's headline font as Base64 for documents in a WebView: web content cannot see fonts the app has loaded.
import { useEffect, useState } from 'react'
import { Asset } from 'expo-asset'
import { File } from 'expo-file-system'
import { SpaceGrotesk_600SemiBold } from '@expo-google-fonts/space-grotesk/600SemiBold'

let loading: Promise<string | null> | null = null

function load(): Promise<string | null> {
  loading ??= (async () => {
    const asset = await Asset.fromModule(SpaceGrotesk_600SemiBold).downloadAsync()
    return asset.localUri ? await new File(asset.localUri).base64() : null
  })().catch(() => null)
  return loading
}

/** undefined while loading, null if it is not available (then the system font is used). */
export function useDisplayFont(): string | null | undefined {
  const [font, setFont] = useState<string | null | undefined>(undefined)
  useEffect(() => {
    let alive = true
    void load().then((f) => alive && setFont(f))
    return () => {
      alive = false
    }
  }, [])
  return font
}
