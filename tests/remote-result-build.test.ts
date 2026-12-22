// Result files at the SSH target after a build: the real collection script, here with sh on this machine instead of via ssh.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'

vi.mock('../src/main/locations/remote', async (orig) => ({
  ...(await orig<object>()),
  runRemoteScript: async (_t: unknown, script: string, opts: { stdin?: string }) => ({ code: 0, stdout: execFileSync('sh', ['-c', script], { input: opts.stdin ?? '', encoding: 'utf8' }), stderr: '' })
}))
import type { RemoteTarget } from '../src/main/locations/remote'
import { remoteCollect, remoteMark } from '../src/main/threads/remote-result-files'

it.skipIf(process.platform === 'win32')('shows only intended files after a build at the SSH target', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'leitstand-rb-')))
  const put = (p: string) => {
    mkdirSync(dirname(join(root, p)), { recursive: true })
    writeFileSync(join(root, p), 'x')
  }
  const target = { host: 'ziel' } as RemoteTarget
  await remoteMark(target, 'thr_build')
  await new Promise((r) => setTimeout(r, 1100))
  for (let i = 0; i < 4400; i++) put(i % 2 ? `target/debug/deps/f${i}.rmeta` : `app/build/intermediates/res/i${i}.png`)
  put('ios/build/Build/Intermediates.noindex/a.png')
  put('ios/A.xcodeproj/project.pbxproj')
  put('dist/index.html')
  put('dist/app.apk')
  put('target/zz/bericht.pdf')
  put('notizen.md')
  put('build/selbst.md')
  const files = await remoteCollect(target, root, 'thr_build', ['./build/selbst.md'], new Set())
  expect(files.map((f) => f.path.split(`${root}/`)[1])).toEqual(['build/selbst.md', 'dist/app.apk', 'notizen.md', 'target/zz/bericht.pdf'])
})
