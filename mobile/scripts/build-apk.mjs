// Builds the installable Android file: node scripts/build-apk.mjs → dist/Alraune-<version>-<versionCode>.apk
// Needs the Android SDK (ANDROID_HOME), JDK 17 (JAVA_HOME) and the release key, see README "Android".
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const { version, android } = JSON.parse(readFileSync(join(root, 'app.json'), 'utf8')).expo
// A Mac address from .env.local must not end up in an app that goes to other people
const env = { ...process.env, EXPO_PUBLIC_DEFAULT_MACS: '', EXPO_NO_DOTENV: '1', NODE_ENV: 'production' }
const run = (cmd, args, cwd = root) => execFileSync(cmd, args, { cwd, env, stdio: 'inherit' })

// prebuild rewrites the scripts in package.json; keep ours
const pkg = readFileSync(join(root, 'package.json'))
try {
  run('npx', ['expo', 'prebuild', '--platform', 'android', '--clean', '--no-install'])
} finally {
  writeFileSync(join(root, 'package.json'), pkg)
}
// Real phones only: 64-bit ARM and older 32-bit ARM.
// Without the dev server address, React Native writes this computer's own IP into the app's resources
run('./gradlew', ['assembleRelease', '-PreactNativeDevServerIp=localhost', '-PreactNativeArchitectures=arm64-v8a,armeabi-v7a'], join(root, 'android'))
const out = join(root, 'dist', `Alraune-${version}-${android.versionCode}.apk`)
mkdirSync(join(root, 'dist'), { recursive: true })
copyFileSync(join(root, 'android/app/build/outputs/apk/release/app-release.apk'), out)
console.log(out)
