// Writes the store entry of the iPhone app from texts/ and dist/store/ (see render.mjs) to the version being prepared.
// Run backup.mjs first. Sets the version to go live by itself once Apple approves it. Does not submit anything, and leaves price, countries, review contact, privacy and content
// rights alone: those are the owner's.
//   node store/upload.mjs texts | shots | build <build number> | all <build number>
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { api, APP_ID, check, draft } from './asc.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const LOCALES = ['de-DE', 'en-US']
const DISPLAY = 'APP_IPHONE_67'
const [what, buildNumber] = process.argv.slice(2)
const wants = (x) => what === x || what === 'all'
if (!['texts', 'shots', 'build', 'all'].includes(what)) throw new Error('texts | shots | build <number> | all <number>')

const app = await check()
const { version, info } = await draft()
console.log(`${app.attributes.name} ${version.attributes.versionString} (${version.attributes.appStoreState})`)

const list = (path) => api('GET', path).then((r) => r.data)
async function save(type, parent, locale, attributes) {
  const found = (await list(`/v1/${parent.type}/${parent.id}/${type}?limit=50`)).find((l) => l.attributes.locale === locale)
  if (found) return (await api('PATCH', `/v1/${type}/${found.id}`, { data: { type, id: found.id, attributes } })).data
  const relation = parent.type === 'appInfos' ? 'appInfo' : 'appStoreVersion'
  return (await api('POST', `/v1/${type}`, { data: { type, attributes: { locale, ...attributes }, relationships: { [relation]: { data: { type: parent.type, id: parent.id } } } } })).data
}

if (wants('texts')) {
  const first = (await list(`/v1/apps/${APP_ID}/appStoreVersions?limit=10`)).length === 1
  for (const locale of LOCALES) {
    const text = JSON.parse(readFileSync(join(here, 'texts', `${locale}.json`)))
    await save('appInfoLocalizations', info, locale, text.info)
    // Apple takes "What's new" only from the second version on
    await save('appStoreVersionLocalizations', version, locale, { ...text.version, description: text.version.description.join('\n'), ...(first ? {} : { whatsNew: text.whatsNew }) })
    console.log(`Texts ${locale}`)
  }
  await api('PATCH', `/v1/appStoreVersions/${version.id}`, { data: { type: 'appStoreVersions', id: version.id, attributes: { releaseType: 'AFTER_APPROVAL' } } })
  const notes = readFileSync(join(here, 'texts/review-notes.txt'), 'utf8').trim()
  const detail = await api('GET', `/v1/appStoreVersions/${version.id}/appStoreReviewDetail`, null, { missing: true })
  // Contact details are entered in App Store Connect by hand; only the notes come from here.
  // Apple changes existing notes only after the contact is complete
  const attributes = { notes, demoAccountRequired: false }
  if (detail?.data) await api('PATCH', `/v1/appStoreReviewDetails/${detail.data.id}`, { data: { type: 'appStoreReviewDetails', id: detail.data.id, attributes } })
  else await api('POST', '/v1/appStoreReviewDetails', { data: { type: 'appStoreReviewDetails', attributes, relationships: { appStoreVersion: { data: { type: 'appStoreVersions', id: version.id } } } } })
  console.log('Release after approval, review notes')
}

if (wants('shots')) {
  // Check both languages before anything is deleted. If an upload breaks off, simply run this again.
  const files = JSON.parse(readFileSync(join(here, 'texts/slides.json'))).map((s, i) => `${String(i + 1).padStart(2, '0')}-${s.id}.png`)
  const locs = await list(`/v1/appStoreVersions/${version.id}/appStoreVersionLocalizations`)
  for (const locale of LOCALES) {
    const lost = files.filter((f) => !existsSync(join(here, '../dist/store', locale, f)))
    if (lost.length) throw new Error(`${locale}: ${lost.join(', ')} missing, run render.mjs first`)
    if (!locs.some((l) => l.attributes.locale === locale)) throw new Error(`${locale} is missing, write the texts first`)
  }
  for (const locale of LOCALES) {
    const dir = join(here, '../dist/store', locale)
    const loc = locs.find((l) => l.attributes.locale === locale)
    const set = (await list(`/v1/appStoreVersionLocalizations/${loc.id}/appScreenshotSets`)).find((s) => s.attributes.screenshotDisplayType === DISPLAY)
      ?? (await api('POST', '/v1/appScreenshotSets', { data: { type: 'appScreenshotSets', attributes: { screenshotDisplayType: DISPLAY }, relationships: { appStoreVersionLocalization: { data: { type: 'appStoreVersionLocalizations', id: loc.id } } } } })).data
    for (const old of await list(`/v1/appScreenshotSets/${set.id}/appScreenshots`)) await api('DELETE', `/v1/appScreenshots/${old.id}`)
    const ids = []
    for (const file of files) {
      const bytes = readFileSync(join(dir, file))
      const { data } = await api('POST', '/v1/appScreenshots', { data: { type: 'appScreenshots', attributes: { fileName: file, fileSize: bytes.length }, relationships: { appScreenshotSet: { data: { type: 'appScreenshotSets', id: set.id } } } } })
      for (const op of data.attributes.uploadOperations) {
        const res = await fetch(op.url, { method: op.method, headers: Object.fromEntries(op.requestHeaders.map((h) => [h.name, h.value])), body: bytes.subarray(op.offset, op.offset + op.length), signal: AbortSignal.timeout(120_000) })
        if (!res.ok) throw new Error(`${file}: upload ${res.status}`)
      }
      await api('PATCH', `/v1/appScreenshots/${data.id}`, { data: { type: 'appScreenshots', id: data.id, attributes: { uploaded: true, sourceFileChecksum: createHash('md5').update(bytes).digest('hex') } } })
      ids.push(data.id)
    }
    await api('PATCH', `/v1/appScreenshotSets/${set.id}/relationships/appScreenshots`, { data: ids.map((id) => ({ type: 'appScreenshots', id })) })
    // Apple processes pictures afterwards and can still refuse them
    for (let tries = 0; ; tries++) {
      const states = (await list(`/v1/appScreenshotSets/${set.id}/appScreenshots`)).map((x) => x.attributes.assetDeliveryState?.state)
      if (states.includes('FAILED')) throw new Error(`${locale}: Apple refused a picture`)
      if (states.length === files.length && states.every((x) => x === 'COMPLETE')) break
      if (tries > 30) throw new Error(`${locale}: pictures are still being processed, look in App Store Connect`)
      await new Promise((r) => setTimeout(r, 3000))
    }
    console.log(`${files.length} pictures ${locale}`)
  }
}

if (wants('build')) {
  if (!buildNumber) throw new Error('Which build number?')
  const [build] = await list(`/v1/builds?filter[app]=${APP_ID}&filter[version]=${encodeURIComponent(buildNumber)}`)
  if (build?.attributes.processingState !== 'VALID') throw new Error(`Build ${buildNumber} is not ready: ${build?.attributes.processingState ?? 'not found'}`)
  await api('PATCH', `/v1/appStoreVersions/${version.id}/relationships/build`, { data: { type: 'builds', id: build.id } })
  console.log(`Build ${buildNumber}`)
}
