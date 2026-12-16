// Erkennung der Harnesses (which + --version + Login-Hinweis). Die eigentliche Prüfung steckt je Adapter in detect();
// diese Datei bündelt den Zugriff für Routing und Oberfläche.
export { cachedHarness, listHarnesses, refreshHarnesses } from './registry'
export { findBinary, searchPath } from './util'
