import { spawn } from 'node:child_process'

/** Open a terminal in the folder: macOS Terminal.app, Windows PowerShell in its own window, Linux the default terminal. */
export function openTerminal(dir: string): Promise<boolean> {
  const tries: [string, string[]][] =
    process.platform === 'darwin'
      ? [['open', ['-a', 'Terminal', dir]]]
      : process.platform === 'win32'
        ? [['cmd.exe', ['/d', '/c', 'start', '""', '/D', dir, 'powershell.exe', '-NoLogo']]]
        : [['x-terminal-emulator', []], ['gnome-terminal', ['--working-directory=' + dir]], ['konsole', ['--workdir', dir]], ['xfce4-terminal', ['--working-directory=' + dir]], ['xterm', []]]
  return tries.reduce<Promise<boolean>>(
    (prev, [cmd, args]) =>
      prev.then((ok) => ok || new Promise<boolean>((resolve) => {
        try {
          const child = spawn(cmd, args, { cwd: dir, detached: true, stdio: 'ignore', windowsHide: false })
          child.once('error', () => resolve(false))
          child.once('spawn', () => {
            child.unref()
            resolve(true)
          })
        } catch {
          resolve(false)
        }
      })),
    Promise.resolve(false)
  )
}
