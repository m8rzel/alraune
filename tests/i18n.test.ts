import { afterEach, describe, expect, it } from 'vitest'
import { getLocale, setLocale, t, tFor, tn, userLanguageRule, DEFAULT_LOCALE, LOCALES } from '@shared/i18n'
import de from '@shared/i18n/de'

describe('i18n', () => {
  afterEach(() => setLocale('de'))

  it('defaults to English', () => {
    expect(DEFAULT_LOCALE).toBe('en')
    setLocale('nonsense')
    expect(getLocale()).toBe('en')
    expect(t('Settings…')).toBe('Settings…')
  })

  it('translates to German and fills placeholders', () => {
    expect(tFor('de', 'Settings…')).toBe('Einstellungen…')
    expect(tFor('de', 'Quit {name}', { name: 'Alraune' })).toBe('Alraune beenden')
    expect(tFor('en', 'Quit {name}', { name: 'Alraune' })).toBe('Quit Alraune')
  })

  it('falls back to English for missing translations', () => {
    expect(tFor('de', 'Text that has no translation')).toBe('Text that has no translation')
  })

  it('picks singular and plural', () => {
    setLocale('en')
    expect(tn(1, '{count} thread', '{count} threads')).toBe('1 thread')
    expect(tn(3, '{count} thread', '{count} threads')).toBe('3 threads')
  })

  it('tells agents the language of the app', () => {
    expect(userLanguageRule('de')).toContain('German')
    expect(userLanguageRule('en')).toContain('English')
  })

  it('German catalog keeps every placeholder of the English source', () => {
    for (const [en, deText] of Object.entries(de)) {
      const source = en.includes('\u0004') ? en.split('\u0004')[1] : en
      const want = (source.match(/\{\w+\}/g) ?? []).sort()
      const got = (deText.match(/\{\w+\}/g) ?? []).sort()
      expect(got, `${en} → ${deText}`).toEqual(want)
    }
  })

  it('offers English and German', () => {
    expect(LOCALES.map((l) => l.id)).toEqual(['en', 'de'])
  })
})
