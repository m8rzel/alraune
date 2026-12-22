// Windows: find CLIs via their extensions and start npm shims (.cmd) without a shell; terminal shell per system.
import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { binaryNames, launchable, npmShimTarget } from '../src/main/harness/util'
import { localShell } from '../src/main/threads/pty'

// This is how npm (cmd-shim) creates a global command under %APPDATA%\npm
const SHIM = [
  '@ECHO off',
  'GOTO start',
  ':find_dp0',
  'SET dp0=%~dp0',
  'EXIT /b',
  ':start',
  'SETLOCAL',
  'CALL :find_dp0',
  '',
  'IF EXIST "%dp0%\\node.exe" (',
  '  SET "_prog=%dp0%\\node.exe"',
  ') ELSE (',
  '  SET "_prog=node"',
  '  SET PATHEXT=%PATHEXT:;.JS;=;%',
  ')',
  '',
  'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*'
].join('\r\n')

describe('launching CLIs on Windows', () => {
  it('looks for .exe before .cmd on Windows, otherwise only the name', () => {
    expect(binaryNames('codex', 'win32')).toEqual(['codex.exe', 'codex.cmd', 'codex.bat', 'codex.com'])
    expect(binaryNames('claude.exe', 'win32')).toEqual(['claude.exe'])
    expect(binaryNames('codex', 'darwin')).toEqual(['codex'])
    expect(binaryNames('codex', 'linux')).toEqual(['codex'])
  })

  it('reads the target script of an npm shim', () => {
    expect(npmShimTarget(join('npm', 'codex.cmd'), () => SHIM)).toBe(join('npm', 'node_modules', '@openai', 'codex', 'bin', 'codex.js'))
    expect(npmShimTarget(join('npm', 'x.cmd'), () => '@echo off\r\nfoo.exe %*')).toBeNull()
    expect(
      npmShimTarget('x.cmd', () => {
        throw new Error('fehlt')
      })
    ).toBeNull()
  })

  it('leaves commands on macOS and Linux and .exe on Windows unchanged', () => {
    expect(launchable('/usr/local/bin/codex', ['exec', '--json'], 'darwin')).toEqual({ cmd: '/usr/local/bin/codex', args: ['exec', '--json'] })
    expect(launchable('C:\\x\\claude.exe', ['-p'], 'win32')).toEqual({ cmd: 'C:\\x\\claude.exe', args: ['-p'] })
  })

  it('starts a .cmd without a readable shim via cmd.exe with quotes', () => {
    const l = launchable('C:\\nirgends\\tool.cmd', ['a b', 'sag "hi"'], 'win32')
    expect(l.windowsVerbatimArguments).toBe(true)
    expect(l.args.slice(0, 3)).toEqual(['/d', '/s', '/c'])
    expect(l.args[3]).toBe('""C:\\nirgends\\tool.cmd" "a b" "sag ""hi""""')
  })
})

describe('terminal shell', () => {
  it('takes the matching shell per system', () => {
    expect(localShell('win32', {})).toEqual({ cmd: 'powershell.exe', args: ['-NoLogo'] })
    expect(localShell('linux', {})).toEqual({ cmd: '/bin/bash', args: ['-l'] })
    expect(localShell('darwin', {})).toEqual({ cmd: '/bin/zsh', args: ['-l'] })
    expect(localShell('linux', { SHELL: '/usr/bin/fish' })).toEqual({ cmd: '/usr/bin/fish', args: ['-l'] })
  })
})
