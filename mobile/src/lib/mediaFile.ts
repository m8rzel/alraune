// Save, share or copy an image or video of the chat, or share an artifact as a file: fetches the file from the Mac into the
// cache folder, then hands it to the photo library, the share sheet or the clipboard.
import { Platform, Share } from 'react-native'
import * as Clipboard from 'expo-clipboard'
import { cacheDirectory, deleteAsync, downloadAsync, makeDirectoryAsync, readAsStringAsync, writeAsStringAsync } from 'expo-file-system/legacy'
import { requestPermissionsAsync, saveToLibraryAsync } from 'expo-media-library/legacy'
import * as Sharing from 'expo-sharing'
import { RemoteCallError, type Transport } from '@/api/transport'
import { fileName } from './attachments'
import { t } from '@/i18n'

export interface ChatFile {
  path: string
  kind: 'image' | 'video'
}

/** Only the file of the last action is kept: the share sheet may still read it after this function returns */
const DIR = `${cacheDirectory}chat-media/`

async function emptyDir(): Promise<void> {
  await deleteAsync(DIR, { idempotent: true })
  await makeDirectoryAsync(DIR, { intermediates: true })
}

async function download(url: string, name: string): Promise<string> {
  const res = await downloadAsync(url, DIR + encodeURIComponent(name))
  if (res.status !== 200) throw new Error(t('The file could not be loaded from the Mac.'))
  return res.uri
}

async function fetchFile(transport: Transport, f: ChatFile): Promise<string> {
  await emptyDir()
  const name = fileName(f.path).replace(/[^\p{L}\p{N}_. -]+/gu, '_')
  let url: string
  try {
    url = await transport.mediaUrl(f.path)
  } catch (err) {
    // Older versions of Alraune on the Mac hand out videos only; for an image the large preview does it too
    if (f.kind !== 'image' || !(err instanceof RemoteCallError) || err.status !== 404) throw err
    return savePreview(transport, f, name)
  }
  return download(url, name)
}

/** An artifact as a file in one of the Mac's formats, under the name the Mac gives it; version: an older one, null = current */
export async function fetchArtifactFile(transport: Transport, artifactId: string, format: string, version: number | null): Promise<string> {
  const f = await transport.artifactFile(artifactId, format, version)
  await emptyDir()
  return download(f.url, f.name.replace(/[/\\:\u0000-\u001f]+/g, '_'))
}

async function savePreview(transport: Transport, f: ChatFile, name: string): Promise<string> {
  const m = /^data:image\/(png|jpeg|gif|webp);base64,/.exec((await transport.call('files.thumbnail', f.path, 2000)) ?? '')
  const data = m?.input.slice(m[0].length)
  if (!m || !data) throw new Error(t('The file could not be loaded from the Mac.'))
  const uri = `${DIR}${encodeURIComponent(name.replace(/\.\w+$/, ''))}.${m[1] === 'jpeg' ? 'jpg' : m[1]}`
  await writeAsStringAsync(uri, data, { encoding: 'base64' })
  return uri
}

export async function saveMedia(transport: Transport, f: ChatFile): Promise<void> {
  // Only the right to add, never to read the photos
  if (!(await requestPermissionsAsync(true)).granted) throw new Error(t('Allow Alraune to add photos in iOS Settings.'))
  await saveToLibraryAsync(await fetchFile(transport, f))
}

export async function shareMedia(transport: Transport, f: ChatFile): Promise<void> {
  await shareFile(await fetchFile(transport, f))
}

export async function shareFile(uri: string): Promise<void> {
  // Android's share sheet takes files only through expo-sharing
  if (Platform.OS === 'android') await Sharing.shareAsync(uri)
  else await Share.share({ url: uri })
}

/** PNG and JPEG as they are; for other formats the clipboard gets the preview (PNG) */
export async function copyImage(transport: Transport, f: ChatFile): Promise<void> {
  const plain = /\.(png|jpe?g)$/i.test(f.path)
  if (plain) return Clipboard.setImageAsync(await readAsStringAsync(await fetchFile(transport, f), { encoding: 'base64' }))
  const preview = (await transport.call('files.thumbnail', f.path, 2000)) ?? ''
  if (!preview.startsWith('data:image/')) throw new Error(t('The file could not be loaded from the Mac.'))
  await Clipboard.setImageAsync(preview.slice(preview.indexOf(',') + 1))
}
