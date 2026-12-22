// Workaround for a file descriptor leak in node-pty 1.1.0 on macOS (src/unix/pty.cc, pty_posix_spawn):
// On spawn, besides the master node-pty manages as _fd, an extra /dev/ptmx stays open: the loop
// at the end of pty_posix_spawn (`for (; count > 0; count--) close(low_fds[count]);`) never closes low_fds[0].
// Every terminal thus left an open PTY master in the main process
// (measured live: +1 /dev/ptmx per opened terminal). macOS has only a few hundred PTYs system-wide (kern.tty.ptmx_max);
// a long-running Leitstand would gradually have used them up – also for Terminal.app and other programs.
// The slave side doesn't stay open (re-measured: after 5 starts only 5 extra ptmx, no ttys). If a
// node-pty update fixes this, tests/pty-leak.test.ts will speak up, and this workaround can go.
//
// Detection without guessing: compare open character devices before and after the (synchronous) spawn. Newly added
// PTY masters of the same device group except the new terminal's master are exactly the leak. Other terminals
// (already open before the spawn) are never touched.
import { closeSync, fstatSync, readdirSync } from 'node:fs'

const major = (rdev: number) => (rdev >>> 24) & 0xff

/** Open character devices of this process: descriptor → device number (rdev). macOS only (/dev/fd). */
export function charDeviceFds(): Map<number, number> {
  const out = new Map<number, number>()
  let names: string[]
  try {
    names = readdirSync('/dev/fd')
  } catch {
    return out
  }
  for (const n of names) {
    const fd = Number(n)
    if (!Number.isInteger(fd)) continue
    try {
      const st = fstatSync(fd)
      if (st.isCharacterDevice()) out.set(fd, st.rdev)
    } catch {
      /* closed in the meantime (e.g. the descriptor of readdir itself) */
    }
  }
  return out
}

/** Descriptors that stayed open on spawn as PTY masters of the same group in addition to the master. */
export function leakedFds(before: Map<number, number>, after: Map<number, number>, masterFd: number): number[] {
  const masterRdev = after.get(masterFd)
  if (masterRdev === undefined) return []
  const out: number[] = []
  for (const [fd, rdev] of after) {
    if (fd === masterFd || major(rdev) !== major(masterRdev)) continue
    if (before.get(fd) === rdev) continue // was already open before
    out.push(fd)
  }
  return out
}

/** Starts a terminal via spawnFn and closes node-pty's leak (macOS only). */
export function spawnWithoutLeak<T>(spawnFn: () => T, platform: NodeJS.Platform = process.platform): T {
  if (platform !== 'darwin') return spawnFn()
  const before = charDeviceFds()
  const proc = spawnFn()
  const masterFd = (proc as { _fd?: unknown } | null)?._fd
  if (typeof masterFd !== 'number') return proc
  const leaked = leakedFds(before, charDeviceFds(), masterFd)
  // Exactly one leak per start is known; with more candidates rather close nothing than a foreign descriptor
  if (leaked.length > 1) {
    console.warn(`[pty] ${leaked.length} new PTY descriptors at start, none closed`)
    return proc
  }
  for (const fd of leaked) {
    try {
      closeSync(fd)
    } catch {
      /* already closed */
    }
  }
  return proc
}
