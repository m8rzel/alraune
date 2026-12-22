// Full disk during sync: detect it, report it clearly, leave nothing half-done and continue later.
//
// Test switch (test instances only, LEITSTAND_TEST=1): if LEITSTAND_TEST_DISK_FULL points to a file and it exists,
// sync writes fail with ENOSPC – if the file contains a path, only below it. This simulates a "disk
// almost full" without filling a disk; delete the file = space free again.
import { existsSync, readFileSync } from 'node:fs'
import { t } from '@shared/i18n'

export function noSpaceMessage(): string {
  return t('There is no space left on this device – please free up storage; syncing will then continue on its own')
}

/** "No space" error: file system (ENOSPC, EDQUOT) or SQLite (database or disk full) */
export function isNoSpace(e: unknown): boolean {
  if (!e || typeof e !== 'object') return false
  const code = (e as { code?: unknown }).code
  if (code === 'ENOSPC' || code === 'EDQUOT' || code === 'SQLITE_FULL') return true
  const msg = e instanceof Error ? e.message : ''
  return /\bENOSPC\b|no space left on device|database or disk is full/i.test(msg)
}

/** Error for a (simulated) full disk, as Node produces it */
export function noSpaceError(path: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`ENOSPC: no space left on device, write '${path}'`), { code: 'ENOSPC', errno: -28, syscall: 'write', path })
}

/** Check the test switch (see above); never outside test instances */
export function checkTestDiskFull(path: string, env: NodeJS.ProcessEnv = process.env): void {
  if (env.LEITSTAND_TEST !== '1' || !env.LEITSTAND_TEST_DISK_FULL) return
  const flag = env.LEITSTAND_TEST_DISK_FULL
  if (!existsSync(flag)) return
  let prefix = ''
  try {
    prefix = readFileSync(flag, 'utf8').trim()
  } catch {
    /* empty: everywhere */
  }
  if (!prefix || path.startsWith(prefix)) throw noSpaceError(path)
}
