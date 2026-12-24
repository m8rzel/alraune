// Right-click menu of a file in the chat (images, videos, tiles): the file itself, not just the preview in the window.
import type { MenuItemConstructorOptions } from 'electron'
import { t } from '@shared/i18n'
import type { ResultFileKind } from '@shared/result-files'

export interface FileMenuActions {
  copyImage: () => void
  save: () => void
  reveal: () => void
}

/** Entries for a file; the share menu of the system exists only on the Mac. */
export function fileMenuItems(file: { path: string; kind: ResultFileKind }, platform: NodeJS.Platform, act: FileMenuActions): MenuItemConstructorOptions[] {
  const image = file.kind === 'image'
  return [
    ...(image ? [{ label: t('Copy image'), click: act.copyImage }] : []),
    { label: image ? t('Save image as…') : file.kind === 'video' ? t('Save video as…') : t('Save as…'), click: act.save },
    ...(platform === 'darwin' ? [{ label: t('Share'), role: 'shareMenu' as const, sharingItem: { filePaths: [file.path] } }] : []),
    { type: 'separator' },
    { label: t('Show in Finder'), click: act.reveal }
  ]
}
