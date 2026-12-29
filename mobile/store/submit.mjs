// Compares what Apple has with texts/ and, only with --submit, hands the version in for review.
// Never prints the review contact. Price, countries, privacy and compliance answers stay the owner's;
// if one of them is missing, Apple refuses here and the error names it.
//   node store/submit.mjs            check only
//   node store/submit.mjs --submit   check, then submit
import { readFileSync } from 'node:fs'
import { api, APP_ID, check, draft } from './asc.mjs'

const mode = process.argv[2]
if (mode && mode !== '--submit') throw new Error('nothing | --submit')

const app = await check()
const { version, info } = await draft()
const list = (path) => api('GET', path).then((r) => r.data)
const read = (name) => readFileSync(new URL(`./texts/${name}`, import.meta.url), 'utf8')
const slides = JSON.parse(read('slides.json')).length
const problems = []
const need = (ok, what) => { console.log(ok ? 'ok     ' : 'MISSING', what); if (!ok) problems.push(what) }
const differing = (want, got) => Object.keys(want).filter((k) => want[k] !== got?.attributes[k])

const first = (await list(`/v1/apps/${APP_ID}/appStoreVersions?limit=10`)).length === 1
const versionTexts = await list(`/v1/appStoreVersions/${version.id}/appStoreVersionLocalizations`)
const infoTexts = await list(`/v1/appInfos/${info.id}/appInfoLocalizations`)
for (const locale of ['de-DE', 'en-US']) {
  const text = JSON.parse(read(`${locale}.json`))
  const got = versionTexts.find((l) => l.attributes.locale === locale)
  const differ = [
    ...differing({ ...text.version, description: text.version.description.join('\n'), ...(first ? {} : { whatsNew: text.whatsNew }) }, got),
    ...differing(text.info, infoTexts.find((l) => l.attributes.locale === locale))
  ]
  need(!differ.length, `texts ${locale} as in the repo${differ.length ? `, different: ${differ.join(', ')}` : ''}`)
  const shots = got ? (await api('GET', `/v1/appStoreVersionLocalizations/${got.id}/appScreenshotSets?include=appScreenshots`)).included ?? [] : []
  need(shots.length === slides && shots.every((s) => s.attributes.assetDeliveryState?.state === 'COMPLETE'), `${shots.length} of ${slides} pictures ${locale}`)
}
const contact = (await api('GET', `/v1/appStoreVersions/${version.id}/appStoreReviewDetail`, null, { missing: true }))?.data?.attributes
need(['contactFirstName', 'contactLastName', 'contactPhone', 'contactEmail'].every((k) => contact?.[k]), 'review contact')
need(contact?.notes === read('review-notes.txt').trim(), 'review notes as in the repo')
need(!!app.attributes.contentRightsDeclaration, `content rights: ${app.attributes.contentRightsDeclaration}`)
const build = (await api('GET', `/v1/appStoreVersions/${version.id}/build`)).data
need(build?.attributes.processingState === 'VALID', `build ${build?.attributes.version}`)
need(version.attributes.releaseType === 'AFTER_APPROVAL', 'goes live by itself after approval')
if (problems.length) process.exit(1)
if (!mode) {
  console.log('Checked only, nothing submitted')
  process.exit(0)
}

// Reuse the open submission of an earlier try, but never send along anything else that waits in it
const open = (await list(`/v1/reviewSubmissions?filter[app]=${APP_ID}&filter[platform]=IOS&filter[state]=READY_FOR_REVIEW`))[0]
const sub = open ?? (await api('POST', '/v1/reviewSubmissions', { data: { type: 'reviewSubmissions', attributes: { platform: 'IOS' }, relationships: { app: { data: { type: 'apps', id: APP_ID } } } } })).data
const items = await list(`/v1/reviewSubmissions/${sub.id}/items?include=appStoreVersion`)
if (items.some((i) => i.relationships.appStoreVersion?.data?.id !== version.id)) throw new Error('The open submission contains something else, look in App Store Connect')
if (!items.length)
  await api('POST', '/v1/reviewSubmissionItems', { data: { type: 'reviewSubmissionItems', relationships: { reviewSubmission: { data: { type: 'reviewSubmissions', id: sub.id } }, appStoreVersion: { data: { type: 'appStoreVersions', id: version.id } } } } })
const done = (await api('PATCH', `/v1/reviewSubmissions/${sub.id}`, { data: { type: 'reviewSubmissions', id: sub.id, attributes: { submitted: true } } })).data
console.log('submission', done.attributes.state, done.attributes.submittedDate)
