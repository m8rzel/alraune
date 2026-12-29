// Saves the whole store entry as JSON: node store/backup.mjs [folder]. Every run gets its own folder. Phone number and password stay out.
import { mkdirSync, writeFileSync } from 'node:fs'
import { api, APP_ID, check, draft } from './asc.mjs'

const out = process.argv[2] ?? `dist/store-backup/${new Date().toISOString().slice(0, 19).replaceAll(':', '-')}`
const app = await check()
const { version, info } = await draft()
const get = (p) => api('GET', p, undefined, { missing: true })
const locs = await get(`/v1/appStoreVersions/${version.id}/appStoreVersionLocalizations`)
const data = {
  app,
  version,
  info: await get(`/v1/appInfos/${info.id}?include=primaryCategory,secondaryCategory,ageRatingDeclaration`),
  infoTexts: await get(`/v1/appInfos/${info.id}/appInfoLocalizations`),
  texts: locs,
  build: await get(`/v1/appStoreVersions/${version.id}/build`),
  review: await get(`/v1/appStoreVersions/${version.id}/appStoreReviewDetail`),
  screenshots: await Promise.all(locs.data.map((l) => get(`/v1/appStoreVersionLocalizations/${l.id}/appScreenshotSets?include=appScreenshots`))),
  prices: await get(`/v1/appPriceSchedules/${APP_ID}/manualPrices?include=appPricePoint`)
}
mkdirSync(out, { recursive: true })
writeFileSync(`${out}/entry.json`, JSON.stringify(data, (k, v) => (['contactPhone', 'demoAccountPassword'].includes(k) && v ? '(set)' : v), 2))
console.log(app.attributes.name, version.attributes.versionString, version.attributes.appStoreState, '→', out)
