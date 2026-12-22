// iOS shows only one modal at a time: after closing a sheet, wait briefly before the next sheet, the camera
// or a file picker opens – otherwise the second call hangs silently.
export const SHEET_CLOSE_MS = 450

export function afterSheet(fn: () => void): void {
  setTimeout(fn, SHEET_CLOSE_MS)
}
