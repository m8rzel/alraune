// Alraune Cloud in der App: zentrale Adresse (cloud.alraune.work), Einmal-Link zu den Konto-Seiten
// nur für den eingestellten Server.
import { describe, expect, test } from 'vitest'
import { CLOUD_URL_DEFAULT, resolveCloudUrl } from '@shared/cloud'
import { accountUrl } from '../src/main/sync/billing'

describe('Adresse der Cloud', () => {
  test('ohne Konfiguration die gehostete Cloud, ohne Vorgabe gesperrt', () => {
    expect(CLOUD_URL_DEFAULT).toBe('https://cloud.alraune.work')
    expect(resolveCloudUrl({})).toBe('https://cloud.alraune.work')
    expect(resolveCloudUrl({}, null)).toBeNull()
  })
  test('LEITSTAND_CLOUD_URL setzt sie; nur https, http allein für localhost', () => {
    expect(resolveCloudUrl({ LEITSTAND_CLOUD_URL: 'https://localhost:8443/' })).toBe('https://localhost:8443')
    expect(resolveCloudUrl({ LEITSTAND_CLOUD_URL: 'https://cloud.example.invalid' })).toBe('https://cloud.example.invalid')
    expect(resolveCloudUrl({ LEITSTAND_CLOUD_URL: 'http://127.0.0.1:8787' })).toBe('http://127.0.0.1:8787')
    expect(resolveCloudUrl({ LEITSTAND_CLOUD_URL: 'http://cloud.example.invalid' })).toBeNull()
    expect(resolveCloudUrl({ LEITSTAND_CLOUD_URL: 'https://u:p@cloud.example.invalid' })).toBeNull()
    expect(resolveCloudUrl({ LEITSTAND_CLOUD_URL: 'kein url' })).toBeNull()
    // Vorgabe greift nur ohne Umgebungsvariable
    expect(resolveCloudUrl({}, 'https://cloud.example.invalid')).toBe('https://cloud.example.invalid')
  })
})

describe('Einmal-Link zu den Konto-Seiten', () => {
  const server = 'https://cloud.example.invalid'
  test('nur gleiche Herkunft und genau /konto/anmelden', () => {
    expect(accountUrl('https://cloud.example.invalid/konto/anmelden#t=abc&s=abo', server)).toBe('https://cloud.example.invalid/konto/anmelden#t=abc&s=abo')
    expect(accountUrl('https://evil.example.invalid/konto/anmelden#t=abc', server)).toBeNull()
    expect(accountUrl('http://cloud.example.invalid/konto/anmelden#t=abc', server)).toBeNull()
    expect(accountUrl('https://cloud.example.invalid/billing/mock/x', server)).toBeNull()
    expect(accountUrl('https://cloud.example.invalid/konto/anmelden?next=https://evil.example.invalid', server)).toBeNull()
    expect(accountUrl('https://u:p@cloud.example.invalid/konto/anmelden', server)).toBeNull()
    expect(accountUrl('javascript:alert(1)', server)).toBeNull()
  })
})
