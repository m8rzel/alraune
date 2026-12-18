# Teilen und Abgleichen

Stand: Phase 1 von 4 (18. Dezember 2026). Technik und Schlüssel: [KRYPTO.md](KRYPTO.md). Server: [server/README.md](../server/README.md).

## Grundsatz

Die App braucht keinen Server. Standard ist **Nur lokal**: kein Konto, keine Verbindung, kein Schlüssel-Dialog beim Start –
genau das Verhalten von vorher. Teilen und Abgleichen sind immer eine bewusste Entscheidung, Projekt für Projekt.

## Speicherort für Geteiltes

Einstellungen → **Speicherort & Schlüssel**:

| Wahl | Was passiert |
|---|---|
| Nur lokal | Nichts verlässt das Gerät. |
| Eigener Server | Ein selbst betriebener Sync-Server (Docker, `server/`). Ohne Grenzen, alle Funktionen. |
| Gehostete Cloud | Dieselbe Technik als Abo-Dienst. Noch nicht verfügbar; der Knopf ist sichtbar, aber gesperrt. |

Zurück auf **Nur lokal** trennt die Verbindung und vergisst Konto, Schlüssel und Abgleich-Stand auf diesem Gerät.
Projekte, Chats und Nachrichten bleiben vollständig erhalten.

## Ablauf für eine Person (Phase 1)

1. Server-Adresse eintragen, **Verbinden**.
2. E-Mail-Adresse, Anmeldecode aus der Mail (beim eigenen Server ohne Mailversand steht er im Server-Log).
3. **Schlüssel erzeugen**: 24 Wörter. Aufschreiben oder als PDF sichern, dann drei davon zur Kontrolle eingeben.
   Danach liegen die Wörter nirgends mehr – weder in der App noch auf dem Server.
4. Projekte einzeln einschalten. Mit geht: Projekt, Chats, Nachrichten. Nie dabei: Dateien aus den Ordnern, Logins,
   Schlüssel, lokale Pfade.
5. Weiteres Gerät: anmelden, dann **koppeln** (QR oder Text vom neuen Gerät auf dem alten einfügen, sechsstelligen Code
   vergleichen, bestätigen) oder mit den 24 Wörtern wiederherstellen.

Auf dem anderen Gerät landet ein abgeglichenes Projekt unter `<Datenordner>/geteilt/<id>`, weil der Ordner des ersten
Geräts dort nicht existiert.

## Was der Server sieht

E-Mail-Adresse, Gerätenamen (z. B. „MacBook“ – lesbar, damit die Geräteliste ohne Schlüssel funktioniert), Anzahl und
Größe der Einträge, Zeitpunkte. Keine Titel, keine Inhalte, keine Pfade. Der Ende-zu-Ende-Test prüft das an der rohen Server-Datenbank.

## Grenzen in Phase 1

- Ändern zwei Geräte denselben Thread oder dasselbe Projekt, bevor sie abgeglichen haben, gewinnt die zuletzt
  hochgeladene Fassung als Ganzes (keine Zusammenführung einzelner Felder). Eine noch nicht hochgeladene eigene
  Änderung wird nie von außen überschrieben.
- Die Reihenfolge stützt sich auf die Uhr des hochladenden Geräts. Zeitpunkte mehr als 5 Minuten in der Zukunft
  zählen als „jetzt“, eine leicht falsch gehende Uhr kann aber trotzdem den Ausschlag geben.
- Der Laufstatus eines Threads bleibt auf dem Gerät, auf dem er läuft.
- Bei jedem Abgleich wird jeder Datensatz eines Projekts geprüft; bei sehr großen Projekten kostet das spürbar Zeit.

## Bezahlmodell (Phase 3)

Begrenzt wird nur beim gehosteten Dienst, nie im Code: Selbst betrieben gibt es alles. Stufen Free, Pro, Team, Enterprise;
Preise stehen in der Konfiguration des Dienstes. Zahlungsanbieter hinter einer Schnittstelle, getestet nur gegen eine Attrappe.

## Lizenzen

App und Protokoll-Paket: Apache 2.0 (`LICENSE`, `packages/protocol/LICENSE`). Server: AGPL 3.0 (`server/LICENSE`).

## Phasen

| Phase | Inhalt | Stand |
|---|---|---|
| 1 | Schlüssel, Abgleich für eine Person, Server im Docker, Speicherort-Einstellung | gebaut |
| 2 | Teilen mit Personen und per Link (Schlüssel nach `#`), Sicherheitscode | gebaut |
| 3 | Gehostete Stufen, Abo-Seite, Zahlungsattrappe (Stripe nur hinter Schnittstelle, ohne Konto) | gebaut |
| 4 | Organisationen: Rollen, Teams, Einladen, Entfernen mit Schlüsselwechsel, Notfall-Zugang, Richtlinien | gebaut |

Nachgezogen: Projekt in eine Organisation verschieben und zurück (Teilen-Dialog, Einstellungen → Organisation),
Wiederherstellungs-Kit als PDF und Wiederherstellen mit 24 Wörtern auf einem neuen Gerät, Notfall-Zugang der
Organisation in 3 Teilen (2 genügen), Autor an fremden Nachrichten mit Signatur, „Mit mir geteilt“ in der Seitenleiste,
Teilen-Knopf in Projekt, Thread und Artefakt, Thread als Kopie per Link, Hinweis auf lokale Dateien, Zustand „wartet auf
Freigabe“, Lese-Links mit Passwort, Rolle Gast, Richtlinie „Erlaubte Harnesses“, Anmeldung mit Firmenkonto (OIDC) am
eigenen Server, S3-Speicher (vorbereitet, noch nicht angeschlossen).

Offen: gleichzeitiges Bearbeiten von Artefakten (Rechte Kommentieren/Weiterbearbeiten), Zugriff mit dem Notfall-Zugang
tatsächlich übernehmen, Anhänge als Dateien teilen, S3 an Endpunkte anschließen.

Die Kryptografie ist **noch nicht extern geprüft**.
