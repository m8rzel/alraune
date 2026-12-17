// Umgehung für ein Dateideskriptor-Leck in node-pty 1.1.0 unter macOS (src/unix/pty.cc, pty_posix_spawn):
// Beim spawn bleibt neben dem Master, den node-pty als _fd verwaltet, ein zusätzliches /dev/ptmx offen: Die Schleife
// am Ende von pty_posix_spawn (`for (; count > 0; count--) close(low_fds[count]);`) schließt low_fds[0] nie.
// Jedes Terminal hinterließ so einen offenen PTY-Master im Hauptprozess
// (live gemessen: +1 /dev/ptmx je geöffnetem Terminal). macOS hat systemweit nur wenige hundert PTYs (kern.tty.ptmx_max);
// ein lange laufender Leitstand hätte sie nach und nach aufgebraucht – auch für Terminal.app und andere Programme.
// Die Slave-Seite bleibt nicht offen (nachgemessen: nach 5 Starts nur 5 zusätzliche ptmx, keine ttys). Behebt ein
// node-pty-Update das, meldet sich tests/pty-leak.test.ts, und diese Umgehung kann weg.
//
// Erkennung ohne Raten: offene Zeichengeräte vor und nach dem (synchronen) spawn vergleichen. Neu hinzugekommene
// PTY-Master derselben Gerätegruppe außer dem Master des neuen Terminals sind genau das Leck. Andere Terminals
// (schon vor dem spawn offen) werden nie angefasst.
import { closeSync, fstatSync, readdirSync } from 'node:fs'

const major = (rdev: number) => (rdev >>> 24) & 0xff

/** Offene Zeichengeräte dieses Prozesses: Deskriptor → Gerätenummer (rdev). Nur macOS (/dev/fd). */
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
      /* inzwischen geschlossen (z. B. der Deskriptor von readdir selbst) */
    }
  }
  return out
}

/** Deskriptoren, die beim spawn zusätzlich zum Master als PTY-Master derselben Gruppe offen geblieben sind. */
export function leakedFds(before: Map<number, number>, after: Map<number, number>, masterFd: number): number[] {
  const masterRdev = after.get(masterFd)
  if (masterRdev === undefined) return []
  const out: number[] = []
  for (const [fd, rdev] of after) {
    if (fd === masterFd || major(rdev) !== major(masterRdev)) continue
    if (before.get(fd) === rdev) continue // war schon vorher offen
    out.push(fd)
  }
  return out
}

/** Startet ein Terminal über spawnFn und schließt das Leck von node-pty (nur macOS). */
export function spawnWithoutLeak<T>(spawnFn: () => T, platform: NodeJS.Platform = process.platform): T {
  if (platform !== 'darwin') return spawnFn()
  const before = charDeviceFds()
  const proc = spawnFn()
  const masterFd = (proc as { _fd?: unknown } | null)?._fd
  if (typeof masterFd !== 'number') return proc
  const leaked = leakedFds(before, charDeviceFds(), masterFd)
  // Bekannt ist genau ein Leck je Start; bei mehr Kandidaten lieber nichts schließen als einen fremden Deskriptor
  if (leaked.length > 1) {
    console.warn(`[pty] ${leaked.length} neue PTY-Deskriptoren beim Start, keiner geschlossen`)
    return proc
  }
  for (const fd of leaked) {
    try {
      closeSync(fd)
    } catch {
      /* schon zu */
    }
  }
  return proc
}
