// Languages of the web pages (account pages /konto and link view /l/…). English is the source language: the text inside
// t() is what English readers see. German readers (browser language starting with "de") get the entries of DE below.
// Placeholders: t('Will be deleted on {date}', { date }) – the German entry keeps the same {placeholders}.
// Plurals: tn(n, '{count} device', '{count} devices') – both English forms have a German entry.

/** German texts, keyed by the English source text */
const DE = {
  // shared
  'Error': 'Fehler',
  'Error {status}': 'Fehler {status}',
  'Loading …': 'Wird geladen …',
  'Canceled': 'Abgebrochen',
  'or': 'oder',
  'unlimited': 'unbegrenzt',
  'bytes': 'Byte',

  // account.html
  'Account – Alraune': 'Konto – Alraune',
  'Account': 'Konto',
  'The account pages require JavaScript.': 'Die Konto-Seiten brauchen JavaScript.',
  'Your content is end-to-end encrypted. These pages only show what the server knows about your account.':
    'Deine Inhalte sind Ende-zu-Ende verschlüsselt. Diese Seiten zeigen nur, was der Server über dein Konto weiß.',

  // account.js: sign-in
  'Send sign-in link': 'Anmeldelink schicken',
  'Email address': 'E-Mail-Adresse',
  'If an account exists or may be created for {email}, a sign-in link is on its way. It is valid for 15 minutes and can only be used once.':
    'Wenn es für {email} ein Konto gibt oder geben darf, ist ein Anmeldelink unterwegs. Er gilt 15 Minuten und nur einmal.',
  'Sign in with passkey': 'Mit Passkey anmelden',
  'Subscription, invoices, organization, passkeys, export and deletion.': 'Abo, Rechnungen, Organisation, Passkeys, Export und Löschen.',
  'Signed in': 'Angemeldet',
  'Sign out': 'Abmelden',

  // account.js: sections
  'Subscription': 'Abo',
  'Invoices': 'Rechnungen',
  'Organization': 'Organisation',
  'Export data': 'Daten exportieren',
  'Delete account': 'Konto löschen',

  // account.js: scheduled for deletion
  'Cancel deletion': 'Löschen zurücknehmen',
  'Deletion canceled – your account is unlocked again. The app syncs again on its next start or sync.':
    'Löschen zurückgenommen – dein Konto ist wieder freigegeben. Die App gleicht beim nächsten Start oder Abgleich wieder ab.',
  'Scheduled for deletion': 'Zum Löschen vorgemerkt',
  'Will be deleted on {date}': 'Wird am {date} gelöscht',
  'Then the server deletes your account and everything it stores for it – permanently.':
    'Dann löscht der Server dein Konto und alles, was er dazu speichert – endgültig.',
  'Until then the account is locked: the app does not sync, and subscription and organization cannot be changed. Other members still see shared projects. The data on your devices stays untouched.':
    'Bis dahin ist das Konto gesperrt: Die App gleicht nichts ab, Abo und Organisation lassen sich nicht ändern. Geteilte Projekte sehen die anderen Mitglieder weiter. Die Daten auf deinen Geräten bleiben unberührt.',
  'Back up first': 'Vorher sichern',
  'Everything the server stores for your account, as a ZIP (encrypted as on the server).':
    'Alles, was der Server zu deinem Konto speichert, als ZIP (verschlüsselt wie auf dem Server).',
  'Download ZIP': 'ZIP herunterladen',

  // account.js: subscription
  'active': 'aktiv',
  'trial': 'Testphase',
  'payment due': 'Zahlung offen',
  'canceled': 'gekündigt',
  'no subscription': 'kein Abo',
  'Storage: {used} of {limit}': 'Speicher: {used} von {limit}',
  'Devices: {used} of {limit}': 'Geräte: {used} von {limit}',
  'Links: {used} of {limit}': 'Links: {used} von {limit}',
  'Plan': 'Stufe',
  'renews on {date}': 'verlängert sich am {date}',
  'This server is self-hosted and does not offer subscriptions – there are no limits.':
    'Dieser Server ist selbst gehostet und bietet kein Abo an – es gibt keine Grenzen.',
  'Manage or cancel subscription': 'Abo verwalten oder kündigen',
  'Test mode: payments go through a mock provider, no money is charged.': 'Testbetrieb: Zahlungen laufen über eine Attrappe, es fließt kein Geld.',
  'on request': 'auf Anfrage',
  'free': 'kostenlos',
  '{price} / month': '{price} / Monat',
  'or {price} / year': 'oder {price} / Jahr',
  'Storage: {value}': 'Speicher: {value}',
  'Devices: {value}': 'Geräte: {value}',
  'Links: {value}': 'Links: {value}',
  'Organizations': 'Organisationen',
  'Organizations up to {seats} seats': 'Organisationen bis {seats} Plätze',
  'subscribed': 'gebucht',
  'Yearly': 'Jährlich',
  'Monthly': 'Monatlich',
  'Plans': 'Stufen',

  // account.js: invoices
  'Invoices appear here once the payment integration provides them. Until then you can find them under “Manage or cancel subscription”.':
    'Rechnungen erscheinen hier, sobald die Zahlungsanbindung sie liefert. Bis dahin findest du sie unter „Abo verwalten“.',
  'No invoices yet.': 'Noch keine Rechnungen.',
  'Invoice': 'Rechnung',
  'paid': 'bezahlt',
  'open': 'offen',
  'failed': 'fehlgeschlagen',
  'void': 'storniert',

  // account.js: organizations
  'Owner': 'Besitzer',
  'Admin': 'Admin',
  'Member': 'Mitglied',
  'Organization and seats': 'Organisation und Sitze',
  'Names of organizations and teams are encrypted and only readable in the app. Creating them and distributing keys happens in the app.':
    'Namen von Organisationen und Teams sind verschlüsselt und nur in der App lesbar. Anlegen und Schlüssel verteilen geht in der App.',
  'You are not in any organization.': 'Du bist in keiner Organisation.',
  '{used} seats taken': '{used} Plätze belegt',
  '{used} of {limit} seats taken': '{used} von {limit} Plätzen belegt',
  'waiting for keys': 'wartet auf Schlüssel',
  'Pending invitations': 'Offene Einladungen',
  'until {date}': 'bis {date}',
  'Email address for the invitation': 'E-Mail-Adresse für die Einladung',
  'Invite': 'Einladen',

  // account.js: passkeys
  'Add passkey': 'Passkey hinzufügen',
  'Name, e.g. “MacBook”': 'Name, z. B. „MacBook“',
  'Passkey name': 'Name des Passkeys',
  'With a passkey you sign in here without email – using your fingerprint, face or device PIN.':
    'Mit einem Passkey meldest du dich hier ohne E-Mail an – per Fingerabdruck, Gesicht oder Geräte-PIN.',
  'No passkey yet.': 'Noch kein Passkey.',
  'Remove': 'Entfernen',
  'created {date}': 'angelegt {date}',
  'last used {date}': 'zuletzt {date}',
  'not used yet': 'noch nicht benutzt',
  'Passkeys require PUBLIC_URL in the server configuration.': 'Passkeys brauchen PUBLIC_URL in der Server-Konfiguration.',
  'This browser does not support passkeys.': 'Dieser Browser unterstützt keine Passkeys.',

  // account.js: export
  'Downloads everything the server stores for your account as a ZIP: account, devices, spaces, objects, all entries and files.':
    'Lädt alles, was der Server zu deinem Konto speichert, als ZIP: Konto, Geräte, Bereiche, Objekte, alle Einträge und Dateien.',
  'To be honest: content is stored on the server only in encrypted form. The export therefore contains ciphertext – it only becomes readable with your keys. The app creates a plain-text export.':
    'Ehrlich gesagt: Inhalte liegen auf dem Server nur verschlüsselt. Der Export enthält deshalb Chiffrat – lesbar wird es nur mit deinen Schlüsseln. Einen Export im Klartext macht die App.',

  // account.js: delete account
  '{count} day': '{count} Tag',
  '{count} days': '{count} Tagen',
  'Deletes your account and all server data after a grace period of {days}: ': 'Löscht dein Konto und alle Server-Daten nach {days} Karenzzeit: ',
  'Deletes your account and all server data immediately: ': 'Löscht dein Konto und alle Server-Daten sofort: ',
  '{count} own space with its entries and files': '{count} eigener Bereich samt Einträgen und Dateien',
  '{count} own spaces with their entries and files': '{count} eigene Bereiche samt Einträgen und Dateien',
  '{count} device': '{count} Gerät',
  '{count} devices': '{count} Geräte',
  '{count} passkey': '{count} Passkey',
  '{count} passkeys': '{count} Passkeys',
  'all sessions and links': 'alle Sitzungen und Links',
  'You leave {count} shared space – the others keep it. ': 'Aus {count} geteiltem Bereich trittst du aus – die anderen behalten ihn. ',
  'You leave {count} shared spaces – the others keep them. ': 'Aus {count} geteilten Bereichen trittst du aus – die anderen behalten ihn. ',
  '{count} organization without other members is deleted too. ': '{count} Organisation ohne weitere Mitglieder verschwindet mit. ',
  '{count} organizations without other members are deleted too. ': '{count} Organisationen ohne weitere Mitglieder verschwinden mit. ',
  'Until then the account is locked – the app no longer syncs. You will get an email with the date. You can undo this here on the account pages until then (sign in with an email link or passkey).':
    'Bis dahin ist das Konto gesperrt – die App gleicht nichts mehr ab. Du bekommst eine Mail mit dem Datum. Zurücknehmen kannst du es bis zum Ablauf hier auf den Konto-Seiten (anmelden per E-Mail-Link oder Passkey).',
  'Project and organization names are encrypted – so only an ID is shown here. The data on your devices stays untouched. Server backups rotate; the account disappears from them once their retention period ends.':
    'Projekt- und Organisationsnamen sind verschlüsselt – hier steht deshalb nur eine Kennung. Die Daten auf deinen Geräten bleiben unberührt. Sicherungen des Servers rotieren; dort ist das Konto nach Ablauf ihrer Aufbewahrung verschwunden.',
  'To do first:': 'Vorher noch erledigen:',
  'Cancel the active subscription (under “Subscription” → “Manage or cancel subscription”).': 'Laufendes Abo kündigen (unter „Abo“ → „Abo verwalten“).',
  'Organization (ID {id}…): you are the only owner, and there is {count} other member. Hand over ownership in the app under Settings → Organization.':
    'Organisation (Kennung {id}…): Du bist der einzige Besitzer, dazu {count} weiteres Mitglied. Übergib die Besitzerrolle in der App unter Einstellungen → Organisation.',
  'Organization (ID {id}…): you are the only owner, and there are {count} other members. Hand over ownership in the app under Settings → Organization.':
    'Organisation (Kennung {id}…): Du bist der einzige Besitzer, dazu {count} weitere Mitglieder. Übergib die Besitzerrolle in der App unter Einstellungen → Organisation.',
  'Shared project (ID {id}…): you are the only owner, and there is {count} other member. Hand it over in the app in the share dialog or remove the members.':
    'Geteiltes Projekt (Kennung {id}…): Du bist der einzige Besitzer, dazu {count} weiteres Mitglied. Übergib es in der App im Teilen-Dialog oder entferne die Mitglieder.',
  'Shared project (ID {id}…): you are the only owner, and there are {count} other members. Hand it over in the app in the share dialog or remove the members.':
    'Geteiltes Projekt (Kennung {id}…): Du bist der einzige Besitzer, dazu {count} weitere Mitglieder. Übergib es in der App im Teilen-Dialog oder entferne die Mitglieder.',
  'Sign out and sign in again': 'Abmelden und neu anmelden',
  'Please sign in again to delete your account.': 'Zum Löschen bitte frisch anmelden.',
  'For security, your sign-in must be less than 30 minutes old.': 'Zur Sicherheit muss deine Anmeldung jünger als 30 Minuten sein.',
  'Schedule account for deletion': 'Konto zum Löschen vormerken',
  'Delete account permanently': 'Konto endgültig löschen',
  'Type “{email}” to confirm': 'Zur Bestätigung „{email}“ eintippen',
  'Account deleted': 'Konto gelöscht',
  'Your account and the server data have been deleted. You can close this window.': 'Dein Konto und die Server-Daten sind gelöscht. Du kannst das Fenster schließen.',

  // link.html
  'Shared snapshot – Alraune': 'Geteilte Momentaufnahme – Alraune',
  'End-to-end encrypted': 'Ende-zu-Ende verschlüsselt',
  'Decrypting …': 'Wird entschlüsselt …',
  'This page requires JavaScript: decryption happens only here in the browser.': 'Diese Seite braucht JavaScript: entschlüsselt wird nur hier im Browser.',
  'End-to-end encrypted with Alraune. The key is only in the address after “#” and is never sent to the server.':
    'Ende-zu-Ende verschlüsselt mit Alraune. Der Schlüssel steht nur in der Adresse hinter „#“ und wird nie an den Server geschickt.',

  // link.js: import into the app
  'Import into {product}': 'In {product} übernehmen',
  'this doc': 'dieses Doc',
  'this design': 'dieses Design',
  'this copy': 'diese Kopie',
  'this snapshot': 'diese Momentaufnahme',
  'You can import {what} into {product} as your own project – independent of the original, no account needed. ':
    'Du kannst {what} als eigenes Projekt in {product} übernehmen – unabhängig vom Original, ohne Konto. ',
  '“Open in {product}” fills in the address there; nothing is imported until you confirm. ':
    '„In {product} öffnen“ füllt die Adresse dort vor, übernommen wird erst nach deiner Bestätigung. ',
  'Without the app installed: copy the address and paste it in {product} under “Shared with me” → “Import from link”.':
    'Ohne installierte App: Adresse kopieren und in {product} unter „Mit mir geteilt“ → „Aus Link übernehmen“ einfügen.',
  'Without the app installed: copy the address and paste it in {product} under “Shared with me” → “Import from link” (you will be asked for the password there).':
    'Ohne installierte App: Adresse kopieren und in {product} unter „Mit mir geteilt“ → „Aus Link übernehmen“ einfügen (dort wird auch das Passwort abgefragt).',
  'Open in {product}': 'In {product} öffnen',
  'Copy address': 'Adresse kopieren',
  'Copied': 'Kopiert',
  'Can’t copy – copy the address from the address bar': 'Kopieren nicht möglich – Adresse aus der Adresszeile kopieren',

  // design-view.js
  'Canvas': 'Leinwand',
  'Choose canvas': 'Leinwand wählen',
  'General': 'Allgemein',
  'Section': 'Bereich',
  'Zoom in': 'Vergrößern',
  'Zoom out': 'Verkleinern',
  'Zoom to fit all': 'Alles einpassen',
  'Play': 'Abspielen',
  'Play {name}': '{name} abspielen',
  'Empty whiteboard': 'Leeres Whiteboard',
  'Slides': 'Folien',
  'Slide {n}: {name}': 'Folie {n}: {name}',
  'Previous slide': 'Vorherige Folie',
  'Next slide': 'Nächste Folie',
  'Present': 'Präsentieren',
  'Back': 'Zurück',
  'Next': 'Weiter',
  'Restart': 'Neu starten',
  'Stop playing': 'Abspielen beenden',
  'Whole window': 'Ganzes Fenster',
  'Info': 'Info',

  // link.js: content
  'As of {date}': 'Stand vom {date}',
  '{count} board': '{count} Board',
  '{count} boards': '{count} Boards',
  'Interactive as in the app': 'Interaktiv wie in der App',
  'Preview without scripts – interactive parts don’t run here': 'Vorschau ohne Skripte – interaktive Teile laufen hier nicht',
  '{count} image shown only as a placeholder': '{count} Bild nur als Platzhalter',
  '{count} file was too large for the link': '{count} Datei war zu groß für den Link',
  '{count} files were too large for the link': '{count} Dateien waren zu groß für den Link',
  '{count} images shown only as placeholders': '{count} Bilder nur als Platzhalter',
  'This design contains no boards.': 'Dieses Design enthält keine Boards.',
  'Close': 'Schließen',
  'Download': 'Herunterladen',
  'File': 'Datei',
  'Interactive as in the app – scripts run isolated, without access to this page.':
    'Interaktiv wie in der App – Skripte laufen abgeschottet, ohne Zugriff auf diese Seite.',
  'As of {time} – the way the page looked in {product}. Interactive parts don’t run here.':
    'Stand von {time} – so, wie die Seite in {product} aussah. Interaktive Teile laufen hier nicht.',
  'unknown': 'unbekannt',
  'This page needs scripts or live data. Shown here is its structure without scripts – content that only appears while it runs is missing.':
    'Diese Seite braucht Skripte oder Live-Daten. Hier steht ihr Aufbau ohne Skripte – Inhalte, die erst beim Laufen entstehen, fehlen.',
  'Preview without scripts – interactive parts don’t run here.': 'Vorschau ohne Skripte – interaktive Teile laufen hier nicht.',
  'Page': 'Seite',
  'The file is too large to show here.': 'Die Datei ist zu groß, um sie hier zu zeigen.',
  'Image': 'Bild',
  'The file is not a valid PDF.': 'Die Datei ist kein gültiges PDF.',
  'If your browser doesn’t show the PDF here, download it.': 'Zeigt dein Browser das PDF hier nicht an, lade es herunter.',
  'The web view can’t show this kind of content.': 'Diese Art Inhalt kann die Web-Ansicht nicht zeigen.',
  'Shared doc': 'Geteiltes Doc',
  'Shared design': 'Geteiltes Design',
  'Shared page': 'Geteilte Seite',
  'Shared document': 'Geteiltes Dokument',
  'Shared PDF': 'Geteiltes PDF',
  'Shared image': 'Geteiltes Bild',
  'Shared file': 'Geteilte Datei',
  'Shared content': 'Geteilter Inhalt',
  'Shared copy': 'Geteilte Kopie',
  'Shared snapshot': 'Geteilte Momentaufnahme',
  'Untitled': 'Ohne Titel',
  'Newer kind of link': 'Neuere Art von Link',
  'This link contains content this view doesn’t know yet. Please update the server or open the link in the app.':
    'Dieser Link enthält einen Inhalt, den diese Ansicht noch nicht kennt. Bitte den Server aktualisieren oder den Link in der App öffnen.',
  '{count} conversation': '{count} Unterhaltung',
  '{count} conversations': '{count} Unterhaltungen',
  '{count} doc': '{count} Doc',
  '{count} docs': '{count} Docs',
  '{count} design': '{count} Design',
  '{count} designs': '{count} Designs',
  'Link expires on {date}': 'Link läuft am {date} ab',
  'This snapshot contains no conversations.': 'Diese Momentaufnahme enthält keine Unterhaltungen.',
  'Conversation': 'Unterhaltung',
  'No messages yet.': 'Noch keine Nachrichten.',
  'Question': 'Frage',
  'Answer': 'Antwort',

  // link.js: loading and errors
  'Invalid address': 'Ungültige Adresse',
  'This address is not a valid link.': 'Diese Adresse ist kein gültiger Link.',
  'Incomplete address': 'Adresse unvollständig',
  'The key is missing from the address (the part after “#”). Please open the complete link.':
    'Der Schlüssel fehlt in der Adresse (der Teil hinter „#“). Bitte den vollständigen Link öffnen.',
  'The server is not reachable.': 'Der Server ist nicht erreichbar.',
  'Link expired': 'Link abgelaufen',
  'This link has expired and can no longer be opened. Ask the person who shared it for a new one.':
    'Dieser Link ist abgelaufen und lässt sich nicht mehr öffnen. Bitte die Person, die ihn geteilt hat, um einen neuen.',
  'Link not found': 'Link nicht gefunden',
  'This link was deleted or never existed.': 'Dieser Link wurde gelöscht oder hat nie existiert.',
  'Too many requests – please wait a moment and reload.': 'Zu viele Abrufe – bitte kurz warten und neu laden.',
  'The link could not be loaded.': 'Der Link ließ sich nicht laden.',
  'Decryption failed – is the link complete and unchanged?': 'Entschlüsseln fehlgeschlagen – ist der Link vollständig und unverändert?',
  'Password': 'Passwort',
  'Open': 'Öffnen',
  'Protected link': 'Geschützter Link',
  'This link is additionally protected with a password. You get the password separately from the address.':
    'Dieser Link ist zusätzlich mit einem Passwort geschützt. Das Passwort bekommst du getrennt von der Adresse.',
  'The password is incorrect.': 'Das Passwort ist falsch.',
}

/** Catalogs per language; English needs none (the source text is the English text) */
const CATALOGS = { de: DE }

/** "de" when the browser's preferred language is German, otherwise "en" */
export function detectLanguage(nav = typeof navigator === 'undefined' ? undefined : navigator) {
  const first = (nav?.languages && nav.languages[0]) || nav?.language || ''
  return /^de\b/i.test(first) ? 'de' : 'en'
}

let lang = detectLanguage()

export function getLanguage() {
  return lang
}
/** For tests: switch the language */
export function setLanguage(next) {
  lang = next === 'de' ? 'de' : 'en'
}
/** Tag for toLocaleString/Intl */
export function localeTag() {
  return lang === 'de' ? 'de-DE' : 'en-US'
}

function fill(text, vars) {
  if (!vars) return text
  return text.replace(/\{(\w+)\}/g, (m, k) => (Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : m))
}

/** Translate an English source text (with optional {placeholders}) into the page language */
export function t(source, vars) {
  const catalog = CATALOGS[lang]
  const text = catalog && Object.prototype.hasOwnProperty.call(catalog, source) ? catalog[source] : source
  return fill(text, vars)
}

/** Plural: one/other are English source texts with {count} */
export function tn(count, one, other, vars) {
  return t(count === 1 ? one : other, { count, ...vars })
}

/** Static HTML: <html lang>, <title> and every element marked data-i18n (its English text is the key) */
export function localizeDocument(doc = document) {
  doc.documentElement.lang = lang
  if (doc.title) doc.title = t(doc.title)
  for (const el of doc.querySelectorAll('[data-i18n]')) {
    const key = (el.textContent ?? '').replace(/\s+/g, ' ').trim()
    if (key) el.textContent = t(key)
  }
}

/** All German entries (tests check placeholders) */
export const GERMAN = DE
