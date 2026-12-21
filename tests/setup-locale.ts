// The existing tests check the German texts; they run with the German catalog. English is the app default
// (see tests/i18n.test.ts for both languages).
import { setLocale } from '@shared/i18n'

setLocale('de')
