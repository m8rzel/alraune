# Verschlüsselung beim Teilen und Abgleichen

Stand: Phase 1 (Schlüssel und Sync für eine Person). **Noch nicht extern geprüft.** Alle Verfahren kommen aus
libsodium (über `libsodium-wrappers-sumo`) und `@scure/bip39`. Hier ist nichts selbst erfunden, nur
zusammengesetzt. Der Code dazu liegt in `packages/protocol` (Apache 2.0) und `src/main/sync`.

## Grundsatz

- **Standard ist „Nur lokal“.** Dann gibt es weder Netzverkehr noch Schlüssel noch einen Dialog beim Start.
- Teilen und Abgleichen sind bewusste Entscheidungen, getroffen je Projekt (später auch je Chat, Thread oder Artefakt).
- Der Server, ob eigener oder gehostete Cloud, bekommt nur Verschlossenes zu sehen. Titel sind mitverschlüsselt.
  Gesucht wird nur auf dem Gerät.

## Schlüssel

| Schlüssel | Art | Wo er liegt |
|---|---|---|
| Wiederherstellungs-Schlüssel | 256 Bit Zufall, gezeigt als 24 englische BIP39-Wörter | Nur auf Papier bzw. im ausgedruckten Kit. Die App zeigt ihn einmal und vergisst ihn nach dem Bestätigen (`SyncEngine.confirmKey` überschreibt die Bytes). |
| Personen-Schlüssel | X25519 (Verschließen) + Ed25519 (Signieren) | Wird aus dem Wiederherstellungs-Schlüssel abgeleitet. Auf jedem eingerichteten Gerät liegt er per `safeStorage` verschlossen (Schlüssel im macOS-Schlüsselbund) in den Einstellungen, nie im Klartext in SQLite. |
| Geräte-Schlüssel | Ed25519 je Gerät | Wird vom Personen-Schlüssel signiert (Geräte-Zertifikat), der Server prüft die Signatur. |
| Raum-Schlüssel (privat) | 256 Bit, aus dem Personen-Schlüssel abgeleitet (siehe unten) | Nirgends gespeichert. Der Server hat ihn nur verschlossen; die App nimmt nie, was er liefert, sondern rechnet ihn selbst. |
| Raum-Schlüssel (geteilt, ab Phase 2) | 256 Bit je Bereich | Auf dem Server, je Mitglied verschlossen. `crypto_box_seal` authentifiziert den Absender nicht – ab Phase 2 trägt jeder verschlossene Schlüssel deshalb eine Signatur des Ausstellers. |
| Inhalts-Schlüssel | 256 Bit je Objekt (Projekt …) | Liegt auf dem Server und lokal, verschlossen mit dem Raum-Schlüssel. |

### Ableitung (fest, nie ändern)

```
entropy (32 Byte)            = BIP39-Wörter → Bytes (Prüfsumme wird geprüft)
boxSeed                      = crypto_kdf_derive_from_key(32, 1, "AlrauneP", entropy)
signSeed                     = crypto_kdf_derive_from_key(32, 2, "AlrauneP", entropy)
X25519                       = crypto_box_seed_keypair(boxSeed)
Ed25519                      = crypto_sign_seed_keypair(signSeed)
Personen-Kennung             = base64url(BLAKE2b-128(Ed25519 öffentlich))
privater Raum-Schlüssel      = BLAKE2b-256("alraune-private-space-key-v1", Schlüssel = X25519 geheim)
privater Bereich (Kennung)   = "spc_" + base64url(BLAKE2b-128("alraune-private-space-id-v1", Schlüssel = Ed25519 geheim))[0..16]
```

Weil der private Raum-Schlüssel abgeleitet wird, kann ein Server weder einen eigenen Schlüssel unterschieben noch
einen zweiten „privaten“ Bereich vorschieben. Objekte aus anderen Bereichen übernimmt die App in Phase 1 gar nicht.

Testvektor: Entropie `00 01 … 1f`. Die Wörter, öffentlichen Schlüssel und die Kennung stehen in
`tests/protocol.test.ts`. Schlägt dieser Test fehl, können bestehende Nutzer ihre Schlüssel nicht mehr
wiederherstellen.

## Hüllen

Inhalte werden mit XChaCha20-Poly1305 (IETF) verschlossen und tragen eine zufällige 24-Byte-Nonce. Das Format ist
`a1.` + base64url(nonce ‖ chiffrat). Die Zusatzdaten (AAD) binden jede Hülle an ihren Platz:

- Inhalts-Schlüssel: `<objekt-id>/key`
- Metadaten (Titel): `<objekt-id>/meta`
- Eintrag im Änderungs-Log: `<objekt-id>/<eintrag-id>`

Eine Hülle lässt sich dadurch nicht unbemerkt in ein anderes Objekt oder an einen anderen Eintrag verschieben.
Verändert der Server Bytes, fällt das beim Öffnen auf. Der Eintrag wird dann übersprungen und nicht angewendet.

Eintrags-Kennungen sind BLAKE2b-128 über `art:id:prüfsumme` des Datensatzes, verschlüsselt gehasht mit dem
Inhalts-Schlüssel. Dieselbe Fassung ergibt dieselbe Kennung (der Server nimmt sie nur einmal an); der Server kann aber
keine Vermutung über einen Inhalt an der Kennung bestätigen.

## Sync-Modell

Je Objekt führt der Server ein Änderungs-Log. Er vergibt fortlaufende Nummern, sortiert und speichert, mehr nicht.
Die Geräte holen über `/v1/feed?after=` alles seit ihrem eigenen Stand. Live-Meldungen per WebSocket sind nur ein
Anstoß, dazu kommt jede Minute ein Abgleich.

Konflikte löst die App:

- Hochgeladen wird jede Fassung, deren Prüfsumme der Server noch nicht hat (Tabelle `sync_pushed`, nur Prüfsummen).
  So kommen auch Umbenennungen ohne neuen Zeitstempel und fertig gestreamte Antworten an. Noch laufende Antworten
  warten, bis sie fertig sind. Geholte Fassungen gelten als bekannt und werden nicht zurückgeschickt.
- Projekte und Threads: Jede Fassung trägt den Zeitpunkt ihres Hochladens; die zuletzt hochgeladene gewinnt überall,
  bei Gleichstand entscheidet die Prüfsumme. Geholt wird vor dem Senden, damit eine Änderung vom anderen Gerät nicht
  von einer älteren eigenen Fassung überholt wird. Übernommen wird genau die ankommende Fassung (sonst schicken sich
  die Geräte abweichende Prüfsummen endlos zurück). Ändern zwei Geräte denselben Datensatz zwischen zwei Abgleichen,
  gewinnt die später hochgeladene Fassung als Ganzes.
- Der Status eines Threads (läuft, wartet …) bleibt je Gerät; ein neuer Thread kommt angehalten an.
- Nachrichten: Text und geteilte Metadaten werden übernommen; eigene Felder (Reaktionen, Lesestand) bleiben.
- Artefakte: ab Phase 2 mit einem CRDT (Yjs).

Was mitgeht: Projekt (Name, Farbe, Anweisungen), Threads (Titel, Stand, Harness, Modell) und Nachrichten der Arten
Text, Status, Fehler und Werkzeug (nur der Werkzeugname). Aus den Metadaten gehen nur `harness`, `model` und `name` mit.

Was nie mitgeht:

- lokale Pfade, Arbeitsordner und Worktrees
- Harness-Sitzungen und -Logins
- Sperren
- Anhänge, Ergebnis-Dateien und Werkzeug-Eingaben (sie enthalten Pfade und Befehle)
- Schlüssel

Ein Projekt, das von einem anderen Gerät kommt, bekommt hier einen leeren Ordner unter `<Datenordner>/geteilt/<id>`.

## Neues Gerät

1. **Kopplung** (Commit, dann Aufdecken – wie Bluetooth „Numeric Comparison“):
   1. Das neue Gerät (schon mit demselben Konto angemeldet) erzeugt einen Einmal-Schlüssel (X25519) und eine
      Zufallszahl N. Der QR-Code bzw. Kopplungs-Text enthält den öffentlichen Schlüssel und nur eine Festlegung
      `commit = BLAKE2b(pairingId, pub, N)`.
   2. Das eingerichtete Gerät liest den Text und schickt über den Server eine eigene Zufallszahl O.
   3. Erst danach deckt das neue Gerät N auf; das eingerichtete Gerät prüft sie gegen die Festlegung.
   4. Beide zeigen den Code `BLAKE2b(server, pairingId, pub, commit, N, O) mod 10⁶`. Der Mensch bestätigt ihn auf
      **beiden** Geräten: am neuen („Code stimmt überein“ – vorher übernimmt es keine Antwort, sonst könnte ein Server
      eine eigene unterschieben) und am eingerichteten („freigeben“). Dann verschließt das eingerichtete Gerät den Personen-Schlüssel samt einer neuen
      Anmeldung an den Einmal-Schlüssel (`crypto_box_seal`).

   Wer den Kopplungs-Text unterwegs austauscht, muss sich auf seine Festlegung binden, bevor er O kennt – einen
   passenden Code kann er nicht vorausberechnen (Trefferchance 1 : 1 000 000 je Versuch). Alle Kopplungs-Aufrufe sind
   angemeldet und nur für dasselbe Konto erlaubt; der Server hält alles höchstens 10 Minuten, die Antwort lässt sich
   einmal abholen und wird dann gelöscht.
2. **Wiederherstellungs-Wörter:** Das Gerät leitet den Schlüssel ab und vergleicht die Kennung mit dem Konto.
   Erst bei Übereinstimmung wird er gespeichert.

**Ohne die Wörter und ohne ein eingerichtetes Gerät sind die privaten Daten auf dem Server verloren.** Das sagt die
App beim Einrichten und im Kit. Die Daten auf den Geräten selbst bleiben davon unberührt.

## Was der Server sieht

- Konto: E-Mail-Adresse, öffentliche Schlüssel, Zeitpunkt der Anlage
- Geräte: Namen (vom Nutzer gewählt, z. B. „MacBook“), Zertifikate, letzter Kontakt
- Bereiche und Mitgliedschaften samt Rollen
- Objekte: Art (Projekt …), Zeitpunkte, Größen, Anzahl der Einträge
- Wer wann wie viel geschrieben hat

Nicht sichtbar für ihn: Namen und Titel, Inhalte, Nachrichten, Dateinamen und Schlüssel.

## Bedrohungsmodell (Phase 1)

| Angreifer | Ergebnis |
|---|---|
| Server-Betreiber, Datenbank-Leck | Liest keine Inhalte. Sieht Metadaten wie oben. Kann Einträge zurückhalten oder löschen (Verfügbarkeit), aber nicht unbemerkt ändern. |
| Server oder Zwischenablage tauscht beim Koppeln den Text aus | Der Code passt nicht (Festlegung vor der Zufallszahl des anderen Geräts), ein aufmerksamer Mensch bricht ab. |
| Server schiebt einen eigenen Raum-Schlüssel oder Bereich unter | Wirkungslos: der private Raum-Schlüssel wird abgeleitet, fremde Bereiche werden in Phase 1 nicht übernommen. |
| Gestohlenes, entsperrtes Gerät | Hat Zugang. Abhilfe: Gerät in den Einstellungen entfernen – das beendet seine Anmeldungen und die von ihm ausgestellten, die noch an kein Gerät gebunden sind (gebundene stehen als eigenes Gerät in der Liste). Ungebundene Anmeldungen gelten 15 Minuten, gebundene 180 Tage. Ein Schlüsselwechsel nach dem Entfernen kommt mit Phase 4. |
| Gestohlenes, gesperrtes Gerät | Der Schlüssel liegt im Schlüsselbund verschlossen. |
| Wer die 24 Wörter findet | Hat vollen Zugriff. Deshalb: ausdrucken und sicher ablegen, nicht fotografieren. |
| Anmeldung per E-Mail-Code abgefangen | Gibt Zugang zum Konto, aber nicht zu den Inhalten, weil der Schlüssel fehlt. Kann den Abgleich stören. |

Bekannte Grenzen von Phase 1:

- Geräte-Schlüssel signieren noch nicht jede Anfrage. Die Anmeldung läuft über ein Token (Bearer); an ein Gerät
  gebunden wird es nur mit einem Nachweis: das Gerät signiert das Token mit seinem Geräte-Schlüssel. Ein Kopf mit einer
  Geräte-Kennung allein bindet nie.
- Die 24 Wörter liegen während der Einrichtung als JavaScript-Zeichenkette im Speicher; die lässt sich nicht
  überschreiben, nur die Bytes des Schlüssels (das geschieht, auch wenn die Einrichtung scheitert).
- Unverschlüsseltes http nur für `localhost`; Namen im Heimnetz (`.local`) lassen sich fälschen.
- Nach dem Entfernen eines Geräts gibt es keinen Wechsel des Raum-Schlüssels. Der kommt mit Phase 4.
- Eine Prüfung durch Dritte steht aus.

## Teilen, Links, Organisationen (Phase 2–4)

Bausteine bleiben libsodium; nichts selbst erfunden.

- **Bereich**: eigener zufälliger Bereichs-Schlüssel (32 Byte) mit Version. Jedes Mitglied bekommt ihn als
  `MemberGrant`: mit `crypto_box_seal` an seinen Box-Schlüssel verschlossen und vom Aussteller signiert über
  `alraune-grant-v1\n` + Bereich + Konto + Rolle + Version + BLAKE2b-256(sealedKey). Der Server prüft die Signatur, kann
  sie aber nicht fälschen.
- **Annahme einer Freigabe** (`keyring.acceptGrant`): Signatur gültig, für genau dieses Konto, diesen Bereich und diese
  Version, und der Aussteller ist man selbst, eine per Sicherheitscode bestätigte Person oder für diesen Bereich auf
  diesem Gerät festgehalten. Festgehalten wird der Aussteller der ersten angenommenen Freigabe (wie beim ersten
  SSH-Kontakt). Was der Server als „Admin“ meldet, zählt nie. Ein Schlüsselwechsel von einem anderen Aussteller wird
  erst nach dem Code-Vergleich mit ihm angenommen.
- **Objekte**: Inhalts-Schlüssel je Projekt, mit dem Bereichs-Schlüssel gewickelt; beim Wechsel bekommt jedes Objekt einen
  neuen Inhalts-Schlüssel, der die bisherigen Versionen mitträgt (alte Einträge bleiben lesbar).
- **Schlüsselwechsel** nach Entfernen oder Verlassen: neue Version, Freigaben nur an verbleibende Mitglieder. Verschlüsselt
  wird nur an Schlüssel, die dieses Gerät kennt (selbst freigegeben oder per Code bestätigt, Signatur- und Box-Schlüssel);
  meldet der Server eine unbekannte oder geänderte Identität, bricht der Wechsel ab.
- **Sicherheitscode** (v2): aus Signatur- und Box-Schlüssel beider Personen; ein später ausgetauschter Box-Schlüssel wird
  bei jeder Freigabe abgelehnt (bekannte Identitäten auf dem Gerät). „Teilen“ und „Code stimmt“ schicken den angezeigten Code mit; passt
  die Identität, die der Server dann liefert, nicht mehr dazu, wird nicht geteilt.
- **Links**: eigener Zufallsschlüssel, nur im Fragment der Adresse (`#…`), AAD `link/<id>`. Grenze: Die Leseseite liefert
  der Server aus; ein böswilliger Betreiber könnte eine Fassung ausliefern, die den Fragment-Schlüssel abgreift. Das ist
  die Grenze jeder E2E-Web-Ansicht. Wer das nicht will, teilt mit Personen statt per Link.
- **Organisationen**: Org-Bereich plus Team-Bereiche wie oben. Neue Mitglieder bekommen Schlüssel automatisch von einem
  Admin-Gerät – mit „Sicherheitscode Pflicht“ erst nach bestätigtem Code. Der Server kann diese Regel nicht abschwächen:
  das Gerät hält sie selbst fest (Standard: an).
- **Notfall-Zugang**: 24 eigene Wörter je Organisation, abgeleitete Identität als Pseudo-Konto `org-recovery:<org>`
  (nicht anmeldbar). Die Wörter liegen nach dem Einrichten nirgends.
- **Fremde Bereiche** legen sich nie auf ein schon vorhandenes lokales Projekt (sonst ließe sich ein verlassenes, privat
  weitergeführtes Projekt abziehen).

Bekannte Grenzen von Phase 2–4:

- Erster Kontakt ist Vertrauen beim ersten Mal: Wer den Code nicht vergleicht, kann einer untergeschobenen Person teilen.
  Die App fragt den Vergleich vor jedem Teilen ab.
- Autorenangaben an Nachrichten sind nicht signiert; ein Mitglied mit Schreibrecht kann sie fälschen.
- Projekt-Anweisungen gehen mit; ein Mitglied mit Schreibrecht kann damit die Anweisungen ändern, unter denen der Agent
  eines anderen Mitglieds läuft. Vorsicht bei Personen, denen man nicht traut.
- Zwischen Entfernen und Schlüsselwechsel schreiben andere Geräte noch mit der alten Version, bis ein Admin-Gerät online ist.
- Nach einem Schlüsselwechsel lässt sich ein Projekt nicht mehr verschieben (Server: 409 `history`).
- Notfall-Identität einer Organisation: Admin-Geräte außer dem, das sie eingerichtet hat, übernehmen sie beim ersten Mal
  so, wie der Server sie meldet (Vertrauen beim ersten Mal). Besser wäre eine vom Besitzer signierte Notfall-Identität.
- Ein privates Projekt folgt einem Umzug in einen anderen Bereich nur, wenn sein Inhalts-Schlüssel gleich bleibt (so
  verschiebt ein eigenes Gerät). Wer den privaten Inhalts-Schlüssel nicht kennt – auch ein Mitglied eines fremden
  Bereichs zusammen mit dem Server –, kann kein privates Projekt in seinen Bereich ziehen.
- Der Sicherheitscode (v2) umfasst Signatur- und Box-Schlüssel beider Personen.

## Tests

- `tests/protocol.test.ts`: Testvektor, Rundläufe, Tippfehler, Manipulation, falsche Person, Geräte-Zertifikat,
  Kopplungs-Code und Sicherheitscode
- `tests/sync-records.test.ts`: was mitgeht, ohne Pfade; Ankunft ohne Doppel; Neueres gewinnt
- `tests/sync-e2e.test.ts`: zwei Testinstanzen mit eigenem Datenordner gegen einen echten Server
- `tests/share-unit.test.ts`: Freigaben (fremd, manipuliert, falsche Version/Konto, erster Kontakt), Wechsel, Links
- `tests/share-e2e.test.ts`: zwei Personen gegen einen echten Server – Code-Bindung, Teilen, Nachladen der Geschichte,
  Autoren, Link, Leserolle, Entfernen mit Wechsel, Organisation mit Code-Pflicht
