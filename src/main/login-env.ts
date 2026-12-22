// What only the login shell knows when the app is opened from the Finder or a start menu.
const MARK = '__ENV__'
const NAMES = ['PATH', 'ANDROID_HOME', 'ANDROID_SDK_ROOT', 'ANDROID_USER_HOME', 'ANDROID_EMULATOR_HOME', 'ANDROID_AVD_HOME'] as const

export const LOGIN_ENV_COMMAND = `printf "${MARK}%s\\n" ${NAMES.map((n) => `"$${n}"`).join(' ')}`

/** Values to set. The folders of the shell come first in PATH; anything else that is already set stays. */
export function loginEnv(output: string, env: NodeJS.ProcessEnv): Record<string, string> {
  // Only the last lines are ours: a shell may print a greeting first
  const values = output.split(MARK).slice(-NAMES.length).map((v) => v.split('\n')[0].trim())
  if (values.length < NAMES.length) return {}
  const out: Record<string, string> = {}
  NAMES.forEach((name, i) => {
    if (!values[i]) return
    if (name === 'PATH') out.PATH = [...new Set([...values[i].split(':'), ...(env.PATH ?? '').split(':')])].filter(Boolean).join(':')
    else if (!env[name]) out[name] = values[i]
  })
  return out
}
