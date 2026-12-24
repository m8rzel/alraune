// Android: signs release builds with our own key instead of the debug key of the template. Key and passwords stay outside
// the repo, in ~/.alraune-android/signing.properties (storeFile, storePassword, keyAlias, keyPassword).
// Without that file the build stops: an app signed with another key cannot be updated on the phones that have it.
const { withAppBuildGradle } = require('expo/config-plugins')

const SIGNING = `
def alrauneSigning = new Properties()
def alrauneSigningFile = new File(System.getenv('ALRAUNE_ANDROID_SIGNING') ?: "\${System.getProperty('user.home')}/.alraune-android/signing.properties")
if (alrauneSigningFile.exists()) alrauneSigningFile.withInputStream { alrauneSigning.load(it) }
gradle.taskGraph.whenReady { graph ->
    if (!alrauneSigningFile.exists() && graph.allTasks.any { it.name in ['assembleRelease', 'bundleRelease'] })
        throw new GradleException("Release key missing: \${alrauneSigningFile}, see mobile/README.md")
}
`

module.exports = (config) =>
  withAppBuildGradle(config, (c) => {
    let s = c.modResults.contents
    if (s.includes('alrauneSigning')) return c
    const replace = (from, to) => {
      if (!from.test(s)) throw new Error(`with-release-signing: ${from} not found in app/build.gradle`)
      s = s.replace(from, to)
    }
    replace(/\nandroid \{/, () => `${SIGNING}\nandroid {`)
    replace(/signingConfigs \{/, () => `signingConfigs {
        release {
            if (alrauneSigningFile.exists()) {
                storeFile file(alrauneSigning['storeFile'])
                storePassword alrauneSigning['storePassword']
                keyAlias alrauneSigning['keyAlias']
                keyPassword alrauneSigning['keyPassword']
            }
        }`)
    replace(/(buildTypes \{[\s\S]*?release \{[\s\S]*?)signingConfig signingConfigs\.debug/, (_, before) => `${before}signingConfig signingConfigs.release`)
    c.modResults.contents = s
    return c
  })
