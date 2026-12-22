// Pick attachments on the iPhone (camera, photos, files) and upload them to the Mac in chunks.
// Flow as in the interface: attachments.dataStart → dataAppend (≤ ATTACHMENT_CHUNK_BYTES raw) → dataFinish;
// on error or abort dataAbort, so the space on the Mac is freed.
import { Alert } from 'react-native'
import * as DocumentPicker from 'expo-document-picker'
import { getInfoAsync, readAsStringAsync } from 'expo-file-system/legacy'
import * as ImagePicker from 'expo-image-picker'
import { ATTACHMENT_CHUNK_BYTES } from '@/api/contract'
import type { Transport } from '@/api/transport'
import { isImagePath } from './attachments'
import { t } from '@/i18n'

/** Error message when the user removed the attachment before it finished. */
export const UPLOAD_CANCELLED = 'Upload cancelled'

export type PickSource = 'camera' | 'photos' | 'file'

export interface PickedFile {
  uri: string
  name: string
  image: boolean
  size: number | null
}

function imageName(asset: ImagePicker.ImagePickerAsset): string {
  if (asset.fileName) return asset.fileName
  const ext = asset.mimeType?.split('/')[1]?.replace('jpeg', 'jpg') ?? asset.uri.split('.').pop() ?? 'jpg'
  const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '')
  return `foto-${stamp}.${ext}`
}

/** Open the picker; null = cancelled or no permission (then with a hint). */
export async function pickFile(source: PickSource): Promise<PickedFile | null> {
  if (source === 'file') {
    const res = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true, multiple: false })
    if (res.canceled || !res.assets?.length) return null
    const a = res.assets[0]
    return { uri: a.uri, name: a.name, image: (a.mimeType ?? '').startsWith('image/') || isImagePath(a.name), size: a.size ?? null }
  }
  if (source === 'camera') {
    const perm = await ImagePicker.requestCameraPermissionsAsync()
    if (!perm.granted) {
      Alert.alert(t('Camera not allowed'), t('Allow Alraune to access the camera in iOS Settings.'))
      return null
    }
  }
  const opts: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], quality: 0.85, allowsEditing: false }
  const res = source === 'camera' ? await ImagePicker.launchCameraAsync(opts) : await ImagePicker.launchImageLibraryAsync(opts)
  if (res.canceled || !res.assets?.length) return null
  const a = res.assets[0]
  return { uri: a.uri, name: imageName(a), image: true, size: a.fileSize ?? null }
}

export interface UploadedFile {
  path: string
  name: string
  image: boolean
}

/**
 * Upload a file to the Mac; onProgress gets 0…1. isCancelled is asked before every chunk (user has removed the
 * attachment). Throws with a German message if it fails; an upload that was started is then aborted.
 */
export async function uploadFile(
  transport: Transport,
  file: PickedFile,
  projectId: string | null,
  onProgress: (p: number) => void,
  isCancelled: () => boolean = () => false
): Promise<UploadedFile> {
  let size = file.size
  if (size == null) {
    const info = await getInfoAsync(file.uri)
    size = info.exists ? info.size : 0
  }
  const start = await transport.call('attachments.dataStart', file.name, projectId)
  if ('error' in start) throw new Error(start.error)
  try {
    onProgress(0)
    let pos = 0
    while (pos < size) {
      if (isCancelled()) throw new Error(UPLOAD_CANCELLED)
      const length = Math.min(ATTACHMENT_CHUNK_BYTES, size - pos)
      const chunk = await readAsStringAsync(file.uri, { encoding: 'base64', position: pos, length })
      const ok = await transport.call('attachments.dataAppend', start.id, chunk)
      if (!ok) throw new Error(t('The Mac rejected part of the attachment.'))
      pos += length
      onProgress(size ? pos / size : 1)
    }
    if (isCancelled()) throw new Error(UPLOAD_CANCELLED)
    const done = await transport.call('attachments.dataFinish', start.id)
    if (done.error || !done.path) throw new Error(done.error ?? t('The Mac did not save the attachment.'))
    onProgress(1)
    return { path: done.path, name: done.name || file.name, image: file.image }
  } catch (err) {
    // Free the space on the Mac; an error here no longer changes the result
    void transport.call('attachments.dataAbort', start.id).catch(() => {})
    throw err
  }
}
