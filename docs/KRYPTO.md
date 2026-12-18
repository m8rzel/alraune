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
- Docs und Designs (auch Whiteboards): gleichzeitiges Bearbeiten mit dem CRDT Yjs, siehe nächster Abschnitt.

## Gleichzeitiges Bearbeiten (Docs, Designs, Whiteboards)

Code: `src/main/sync/collab*.ts`. Je Doc bzw. Design führt jedes Gerät ein Yjs-Dokument (Yjs 13.6, MIT, mitgebündelt):

| Teil | Typ | Inhalt | Zusammenführen |
|---|---|---|---|
| `meta` | Y.Map | `kind` (`doc`/`design`), `title`, `mode` | je Feld gewinnt eine Fassung |
| `text` | Y.Text | Markdown des Docs | zeichengenau |
| `boards` | Y.Map | Board-ID → JSON der Eigenschaften | je Board gewinnt eine Fassung |
| `html` | Y.Map → Y.Text | HTML je Board | zeichengenau |
| `notes` | Y.Map | Element-ID → JSON (Notiz, Form, Verbinder …) | je Element gewinnt eine Fassung |
| `order` | Y.Map → Y.Array | Reihenfolge der Boards und Elemente | Verschieben verschiedener Elemente bleibt erhalten |

**Format im Log.** Yjs-Änderungen liegen als eigene Einträge im Änderungs-Log *des Projekts* – gleicher Inhalts-Schlüssel,
gleicher Bereich, gleiche Schlüsselwechsel und Verschiebungen wie die übrigen Datensätze. Der Datensatz (verschlossen wie
jeder andere, AAD `<objekt-id>/<eintrag-id>`):

```
{ t: 'crdt', v: { project_id, doc: 'doc:<id>' | 'design:<id>', u: base64url(Yjs-Update), snap?: true, by?: <E-Mail> } }
```

Eintrags-Kennung: `yjs-` + base64url(BLAKE2b-128(`<doc>\n` ‖ Update, Schlüssel = Inhalts-Schlüssel)). Am Präfix erkennt
der Server verdichtbare Einträge – und damit, dass es sich um eine Änderung an einem Doc/Design handelt (nicht an welchem).

**Ablauf.** Vor dem Holen übernimmt das Gerät eigene Änderungen ins Yjs-Dokument (Unterschied zum zuletzt übernommenen
Stand; Text als kleinste zusammenhängende Änderung). Eintreffende Updates werden angewendet, der zusammengeführte Stand
wird als **neue Version** geschrieben (Verlauf bleibt). Danach gehen eigene Updates hinaus. Speichert der Doc-Editor auf
einem Stand, der inzwischen überholt ist (`baseVersion`), führt die App beide Fassungen dreifach zusammen statt zu
überschreiben. Ebenso Design-Editor und Whiteboard (`changeDesign` → `mergeDesign`): die eigene Änderung wird auf den Stand
von damals angewendet und mit dem jetzigen über dieselbe Yjs-Abbildung zusammengeführt. Ändern beide dasselbe Board bzw.
Element, gilt die eigene (später gespeicherte) Fassung als Ganzes; gegen ein Löschen gewinnt immer die Änderung. Die
Oberfläche sagt dann, welches Element betroffen ist und welche Fassung gilt. Der Board-Editor schickt nach einem schon
zusammengeführten Speichern den gesendeten Text als `baseHtml` mit, bis er neu geladen hat (nichts doppelt, nichts zurückgedreht). Legen zwei Geräte denselben Inhalt unabhängig an (z. B. nach einer Übergabe), nutzen sie dafür dieselbe
Yjs-Kennung (aus Doc-ID und Inhalt) – nichts entsteht doppelt.

**Verdichten.** Hat ein Doc ≥ 200 Einträge, hängt ein schreibberechtigtes Gerät eine Momentaufnahme
(`Y.encodeStateAsUpdate`, `snap: true`) per `POST /v1/objects/:id/compact` an und lässt genau die Einträge löschen, die
es selbst angewendet hat (höchstens 5000, nur Kennungen mit `yjs-`). Wer sie noch nicht geholt hatte, bekommt ihren
Inhalt über die Momentaufnahme. Grenze: Der Server kann nicht prüfen, ob die Momentaufnahme die gelöschten Einträge
wirklich enthält – ein bösartiges Mitglied mit Schreibrecht kann den Doc-Verlauf beim Server so durch einen leeren Stand
ersetzen. Die lokalen Versionen der anderen Geräte bleiben. Gewöhnliche Datensätze kann der Server dabei nie löschen (Route und Speicher prüfen das
Präfix). Das Kontingent gilt wie beim Anhängen.

**Prüfungen beim Schreiben.** Ein Eintrag gilt nur für das Projekt seines Objekts; ein Doc/Design mit derselben ID in
einem anderen lokalen Projekt bleibt unberührt. Board- und Element-IDs müssen dem festen Muster entsprechen (sie werden
zu Dateinamen), Boards höchstens 60 und je 2 MB.

**Grenzen.**

- Gleichzeitige Änderung desselben Boards (Name, Größe, Lage) oder desselben Elements: eine Fassung gewinnt als Ganzes.
  Texte (Doc, Board-HTML) werden zeichengenau zusammengeführt – das HTML kann an Nahtstellen ungültig werden.
- Legen zwei Personen gleichzeitig ein Board mit derselben ID an (gleicher Name), gewinnt ein HTML.
- „Live“ heißt: beim nächsten Abgleich (nach dem Speichern ca. 1,5 s, Anstoß per WebSocket, sonst jede Minute) – kein
  Tastendruck-für-Tastendruck-Abgleich. Design-Editor und Whiteboard übernehmen eingetroffene Fassungen sofort, ohne
  Auswahl, Zoom und Scroll zu verlieren – nur nicht mitten im Ziehen oder Tippen (dann danach; die eigene Änderung wird
  zusammengeführt). Ein offenes Board im Board-Editor lädt nach dem Zusammenführen neu (Auswahl im Board geht dabei verloren).
- Zusammenführen beim Speichern gilt pro Speichern: Wer gleichzeitig dasselbe Element zieht, „gewinnt“ mit dem späteren
  Speichern; im Abgleich zweier gleichzeitiger Updates entscheidet Yjs (höhere Kennung) – auf allen Geräten gleich.
- `by` (wer gerade bearbeitet) ist nicht signiert, nur Anzeige.
- Bilder und andere Dateien neben den Boards gehen nicht mit. Ein einzelnes Update über ca. 2,9 MB (ein riesiges
  Board-HTML) wird nicht hochgeladen; eine Momentaufnahme über dieser Grenze verdichtet nicht (das Log wächst weiter).
- Der Yjs-Stand liegt auf dem Gerät unverschlüsselt in der Datenbank – wie die Docs selbst.

Was mitgeht: Projekt (Name, Farbe, Anweisungen), Threads (Titel, Stand, Harness, Modell) und Nachrichten der Arten
Text, Status, Fehler und Werkzeug (nur der Werkzeugname). Aus den Metadaten gehen nur `harness`, `model` und `name` mit.
Dazu Docs und Designs/Whiteboards des Projekts als Yjs-Stand (Titel, Inhalt, Boards, Elemente; ohne Bilddateien).

Was nie mitgeht:

- lokale Pfade, Arbeitsordner und Worktrees
- Harness-Sitzungen und -Logins
- Sperren
- Ergebnis-Dateien, Dateien aus Projektordnern und Werkzeug-Eingaben (sie enthalten Pfade und Befehle)
- Schlüssel

Ein Projekt, das von einem anderen Gerät kommt, bekommt hier einen leeren Ordner unter `<Datenordner>/geteilt/<id>`.

Angehängte Dateien gehen getrennt als verschlüsselte Blobs mit (Abschnitt „Angehängte Dateien“).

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

## Angehängte Dateien

Was mitgeht: nur Dateien, die ausdrücklich an eine **eigene Nachricht** (Rolle Nutzer) gehängt wurden und als Kopie im
Anhang-Ordner der App liegen (`<Datenordner>/attachments/…`, so legt „Anhängen“ sie ab), höchstens 30 MB und 20 je
Nachricht, und nur in Projekten, die abgeglichen oder geteilt werden. Nie: Projektordner, Ergebnis-Dateien, Dateien
außerhalb des Anhang-Ordners (auch nicht über symbolische Links: maßgeblich ist der echte Pfad), Anhänge von Agent-
oder Koordinator-Nachrichten. Ältere Nachrichten, die noch auf das Original statt auf eine Kopie verweisen, bleiben lokal.

Ablauf (`src/main/sync/files.ts`):

1. Vor dem Senden eines Projekts: je Datei ein frischer Schlüssel (32 Byte), SHA-256 des Klartexts, zufällige
   Blob-Kennung (16 Byte). Die Datei wird in Teile zu 4 MB zerlegt; jedes Teil einzeln mit XChaCha20-Poly1305 und
   zufälliger Nonce verschlossen (`nonce ‖ chiffrat`, 40 Byte mehr als der Klartext). Zusatzdaten:
   `alraune-blob:1:<blob>:<nummer>:<teilzahl>` – ein Teil passt nur an genau diese Stelle genau dieser Datei;
   Vertauschen, Weglassen und Kürzen fallen auf.
2. Hochladen: `POST /v1/objects/:id/blobs` (Kennung, Größe des Chiffrats, Teilzahl), dann Teil für Teil
   `PUT /v1/blobs/:id/parts/:n`, zuletzt `…/complete`. Erst danach trägt die Nachricht den Verweis in `meta.files`
   (Kennung, Schlüssel, Name, Größe, Prüfsumme, Teilgröße) und geht damit – verschlossen mit dem Inhalts-Schlüssel des
   Projekts wie jede Nachricht – zum Server. Der Schlüssel der Datei liegt also nie offen beim Server.
3. Holen: ein empfangendes Gerät prüft den Verweis (feste Form, Grenzen), vergleicht Größe und Teilzahl mit der
   Angabe des Servers, entschlüsselt Teil für Teil in eine `.teil`-Datei, prüft am Ende die SHA-256 und legt die Datei
   unter `<Datenordner>/attachments/<projekt>/sync/<blob>/<name>` ab (Name ohne Pfadanteile). Vermerkt wird das nur
   lokal (`meta.files_local`, geht nicht mit, ändert die Prüfsumme der Nachricht nicht); die Oberfläche zeigt dann
   diese Kopien als Kacheln.
4. Wiederaufnahme: Der Server meldet beim erneuten Anlegen, welche Teile er schon hat; Herunterladen setzt nach dem
   zuletzt vermerkten Teil fort. Netzfehler lassen die Übertragung offen (nächster Abgleich), Abbrechen (`sync.cancelTransfer`)
   verwirft einen Upload auch beim Server; „Wiederholen“ (`sync.retryTransfer`) setzt beides wieder an. Eine
   veränderte oder falsch verschlossene Datei wird verworfen (Zustand „fehlgeschlagen“), nichts Halbes bleibt liegen.

Der Server sieht je Datei: Projekt (Objekt), hochladendes Konto, Größe des Chiffrats (≈ Dateigröße), Teilzahl,
Zeitpunkte. Nicht: Name, Inhalt, Schlüssel, Prüfsumme, zu welcher Nachricht sie gehört.

Grenzen:

- Der Verweis steht in den Metadaten der Nachricht, die Autorensignatur deckt aber nur den Text. Ein Mitglied mit
  Schreibrecht kann einer fremden Nachricht eine eigene Datei unterschieben (wie es heute auch andere Metadaten ändern
  kann). Die Datei wird nur abgelegt und angezeigt, nie ausgeführt; Öffnen geht wie bei jedem Anhang über die
  Freigabeliste der Endungen.
- Wer einmal Mitglied war, kennt die Schlüssel der bis dahin geteilten Dateien. Nach dem Entfernen verweigert der
  Server den Abruf; ein Schlüsselwechsel des Bereichs verschlüsselt alte Dateien nicht neu.
- Der Schlüssel jeder Datei liegt auf den Geräten in der lokalen Datenbank (wie die Datei selbst im Klartext daneben).
- Ein abgebrochener Anhang geht nicht mit; die Nachricht trägt dann nur die übrigen Dateien.

## Was der Server sieht

- Konto: E-Mail-Adresse, öffentliche Schlüssel, Zeitpunkt der Anlage
- Geräte: Namen (vom Nutzer gewählt, z. B. „MacBook“), Zertifikate, letzter Kontakt
- Bereiche und Mitgliedschaften samt Rollen
- Objekte: Art (Projekt …), Zeitpunkte, Größen, Anzahl der Einträge
- Angehängte Dateien: Größe des Chiffrats, Teilzahl, Projekt und hochladendes Konto (nicht Name oder Inhalt)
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
- **Notfall-Identität vom Besitzer signiert** (H-3, geschlossen): Beim Einrichten signiert der Besitzer mit seinem
  Identitäts-Schlüssel (Ed25519) `alraune-org-recovery-v1\n` + Org + `\n` + Kennung + `\n` + boxPublic + `\n` + signPublic
  (`endorseRecovery`, `packages/protocol/src/share.ts`). Der Server nimmt nur eine Signatur der eigenen Identität des
  anfragenden Besitzers an und liefert sie in `GET /v1/orgs/:org` mit. Ein Admin-Gerät gibt der Notfall-Identität erst
  Schlüssel, wenn sie schon bekannt ist (selbst eingerichtet, aus den Wörtern abgeleitet, früher geprüft) oder die
  Signatur gültig ist **und** vom Schlüssel eines Besitzers stammt, dem dieses Gerät traut: Sicherheitscode bestätigt,
  selbst Schlüssel an ihn gegeben oder als Aussteller der Org-Schlüssel festgehalten (`orgs.trustedRecovery`). Sonst
  bekommt sie nichts, und die Einstellungen zeigen den Grund. Eine ersetzte Identität mit gültiger Signatur eines
  vertrauten Besitzers ersetzt die gemerkte (Neu-Einrichten). Die ersetzte merkt sich das Gerät als widerrufen: liefert
  der Server später wieder sie (samt ihrer alten, gültigen Signatur), wird sie abgelehnt.
- **Zugriff mit dem Notfall-Zugang übernehmen** (`orgs.restoreRecovery`, `orgs.restoreRecoveryWords`): Aus 2 Teilen oder
  den 24 Wörtern (BIP39-Prüfsumme fängt Tippfehler ab) wird die Notfall-Identität abgeleitet und gegen die hinterlegte geprüft. Dann weist sich das Gerät beim Server aus:
  Ed25519-Signatur der Notfall-Identität über `alraune-org-recovery-claim-v1\n` + Org + `\n` + eigenes Konto + `\n` +
  Zeitpunkt (höchstens 5 Minuten alt; nur owner/admin der Organisation). Der Server liefert die versiegelten Freigaben an
  die Notfall-Identität (`POST …/recovery/keys`); das Gerät prüft deren Signatur, öffnet sie mit dem Box-Schlüssel der
  Notfall-Identität, versiegelt die Bereichs-Schlüssel neu an das eigene Konto und trägt sich mit selbst signierten
  Freigaben ein (`POST …/recovery/claim`; Server: nur das eigene Konto, nur Bereiche dieser Organisation, Rolle höchstens
  die zur Org-Rolle). Danach gleicht es ab und kann wieder freigeben, entfernen und Schlüssel wechseln. Der Server sieht
  dabei nur versiegelte Schlüssel und Signaturen; die Schlüssel der Notfall-Identität verlassen das Gerät nie und werden
  danach gelöscht.
- **Autorenangaben** (`src/main/sync/author-sig.ts`): In geteilten Bereichen trägt jede eigene Nachricht neben Konto und
  E-Mail `author_sig` = Ed25519 (Identitäts-Signaturschlüssel) über `alraune-author-v1\n` + Nachricht + `\n` + Projekt +
  `\n` + Konto + `\n` + BLAKE2b-256(Inhalt). Ändert sich der eigene Inhalt später, wird vor dem Hochladen neu signiert.
  Geprüft wird beim Anzeigen gegen den per Code bestätigten, sonst den auf dem Gerät zuerst gesehenen Schlüssel der
  Person, sonst gegen den Schlüssel aus der Mitgliederliste des Bereichs (Kennung muss zum Schlüssel passen): „bestätigt“, „nicht prüfbar“ (keine Signatur, ältere Nachricht oder Schlüssel unbekannt) oder „nicht bestätigt“
  (Signatur passt nicht zu Inhalt oder Schlüssel). Ein schon bekannter Autor bleibt beim Empfang; eine Signatur kommt nur
  mit, wenn sie vom selben Konto stammt.
- **Notfall-Zugang in 3 Teilen (2 genügen)**: Auf Wunsch werden die 32 Byte hinter den 24 Wörtern beim Einrichten mit
  Shamir-Secret-Sharing über GF(2^8) aufgeteilt – gerechnet nur von der Bibliothek `shamir-secret-sharing` 0.0.4
  (privy-io, Apache 2.0, ohne Abhängigkeiten, Audits von Cure53 und Zellic), nicht selbst. Ein Teil hat 33 Byte: 32 Byte
  als 24 BIP39-Wörter (Prüfsumme fängt Tippfehler), das letzte Byte als Kennziffer. Die Bibliothek prüft ein
  zusammengesetztes Ergebnis nicht; die App leitet daraus die Identität ab und nimmt sie nur an, wenn sie der
  hinterlegten Notfall-Identität entspricht (`orgs.restoreRecovery`). Ein Teil allein verrät nichts über die Wörter.
- **Wiederherstellungs-Kit**: PDF im Hauptprozess (verstecktes Fenster ohne Skript und Netz, `printToPDF`), nur in die
  Datei, die der Nutzer im Speichern-Dialog wählt (Rechte 0600). Kein QR-Code. Kits gibt es nur während des Einrichtens.
- **Lese-Links mit Passwort** (Format `p1.`, `packages/protocol/src/share.ts`): Der Inhalt liegt unter einem zufälligen
  Inhalts-Schlüssel C (XChaCha20-Poly1305, AAD `link/<id>`). C ist doppelt verschlossen: innen mit P = Argon2id(`crypto_pwhash`,
  NFC-Passwort, Salt 16 Byte, OPSLIMIT/MEMLIMIT_INTERACTIVE; AAD `link/<id>/pw`), außen mit dem Fragment-Schlüssel F aus
  der Adresse (AAD `link/<id>/key`). Wer nur die Adresse oder nur das Passwort hat, kommt nicht an C. Weil F außen liegt,
  kann der Server (kennt den Rumpf, nicht F) Passwörter nicht offline durchprobieren. Beim Öffnen werden die Parameter aus dem Rumpf begrenzt
  (ops ≤ 10, mem ≤ 256 MiB, nur Argon2id13). Das anlegende Gerät hält F und C im Tresor; „Aktualisieren“ verschließt nur
  den Inhalt neu. Links ohne Passwort (`a1.`) bleiben lesbar.
- **Thread-Kopie** als Lese-Link: dieselbe Hülle, die Momentaufnahme enthält nur den gewählten Thread (Merkmal
  `copy: true`); lokale Pfade werden aus Lese-Links entfernt.
- **Link übernehmen** (`src/main/sync/link-import.ts`): Die App holt nur den verschlossenen Rumpf vom Server der Adresse
  (ohne Anmeldung, ohne Cookies, keine Umleitungen) und entschlüsselt lokal mit dem Fragment-Schlüssel – gleiche Prüfung wie
  die Web-Ansicht (`openLink`, Passwort-Parameter begrenzt). Ergebnis ist ein neues, nur lokales Projekt ohne Bezug zum
  Original; der Server erfährt nur, dass der Rumpf abgerufen wurde.
- **Ablauf** setzt der Server durch (410 nach Ablauf, Inhalt beim Aufräumen sofort entfernt). Er ist kein kryptografischer
  Schutz: Wer den Link vor dem Ablauf geöffnet oder übernommen hat, behält den Inhalt.
- **Gast** ist eine eigene Rolle (Rang wie Kommentieren), nur in Bereichen mit genau einem Projekt; die Mitgliederliste
  zeigt einem Gast nur Besitzer und ihn selbst. Gäste legen keine Links an (Server 403, App blendet es aus); wird jemand
  zum Gast (oder Leser) herabgestuft, liefern seine bestehenden Links nichts mehr, solange er kein Schreibrecht hat.
- **Anmeldung mit Firmenkonto (OIDC)** am eigenen Server: Authorization Code mit PKCE, id_token-Prüfung im Server
  (`server/src/oidc.ts`). Sie ersetzt nur die E-Mail-Anmeldung; die Ende-zu-Ende-Schlüssel bleiben unberührt. Die App
  zeigt einen Code, den die Person nach der Anmeldung beim Anbieter auf der Server-Seite eintippt (5 Versuche,
  10 Minuten); erst dann geht die Sitzung an das wartende Gerät. Laufende Vorgänge liegen in der Server-Datenbank.
- **Fremde Bereiche** legen sich nie auf ein schon vorhandenes lokales Projekt (sonst ließe sich ein verlassenes, privat
  weitergeführtes Projekt abziehen).

Bekannte Grenzen von Phase 2–4:

- Erster Kontakt ist Vertrauen beim ersten Mal: Wer den Code nicht vergleicht, kann einer untergeschobenen Person teilen.
  Die App fragt den Vergleich vor jedem Teilen ab.
- Autorenangaben: Ist der Schlüssel eines Autors weder bestätigt noch bekannt, stammt er aus der Mitgliederliste, die
  der Server liefert. Ein Server, der mit einem Mitglied zusammenarbeitet, könnte dann eine Fälschung als „bestätigt“
  erscheinen lassen; mit verglichenem Sicherheitscode nicht. Signiert ist das Konto, nicht die angezeigte E-Mail (sie ist nur Anzeige und bleibt nach dem ersten
  Empfang fest). Ältere Nachrichten ohne Signatur und Personen, deren Schlüssel das Gerät nicht kennt, bleiben „nicht
  prüfbar“. Eine Signatur sagt nicht, ob die Nachricht unverändert ist, wenn der Autor selbst sie bearbeitet hat – nur,
  dass die aktuelle Fassung von ihm stammt. „Nicht bestätigt“ unterscheidet nicht zwischen Fälschung und einer
  Bearbeitung durch ein älteres Programm ohne Signatur.
- Projekt-Anweisungen gehen mit; ein Mitglied mit Schreibrecht kann damit die Anweisungen ändern, unter denen der Agent
  eines anderen Mitglieds läuft. Vorsicht bei Personen, denen man nicht traut.
- Zwischen Entfernen und Schlüsselwechsel schreiben andere Geräte noch mit der alten Version, bis ein Admin-Gerät online ist.
- Nach einem Schlüsselwechsel lässt sich ein Projekt nicht mehr verschieben (Server: 409 `history`).
- Notfall-Zugang übernehmen (auf jedem Gerät, nicht nur auf neuen): Die Freigaben an die Notfall-Identität sind
  signiert, ihr Aussteller wird aber nicht gegen bestätigte Personen geprüft – sonst ginge die Übernahme gerade dann
  nicht, wenn der Besitzer weg ist und nie verglichen wurde. Schon vorhandene Bereichs-Schlüssel ersetzt sie nie. Ein bösartiger Server könnte einen selbst erzeugten
  Bereichs-Schlüssel an die (öffentlich bekannte) Notfall-Identität versiegeln und mit einem eigenen Schlüssel signieren.
  Echte Inhalte öffnet ein solcher Schlüssel nicht – neue Projekte, die man danach in diesen Bereich legt, könnte der
  Server aber lesen. Abhilfe ist der Sicherheitscode-Vergleich mit den übrigen Mitgliedern nach dem Übernehmen.
- Privat → geteilt: Die privaten Fassungen löscht der Server nur, wenn jeder Eintrag des Projekts von Geräten des
  verschiebenden Kontos stammt (sonst könnte ein Admin über den Umweg „erst privat, dann zurück“ fremden Verlauf löschen).
  Lag das Projekt schon einmal geteilt, bleibt das Log, und ältere private Fassungen darin können für die neuen Mitglieder
  lesbar sein.
- Notzugang: Liegen auf dem Gerät schon alle Bereichs-Schlüssel, meldet es Erfolg ohne Anfrage beim Server – auch wenn das
  Konto inzwischen entfernt und der Schlüsselwechsel noch nicht gelaufen ist. Das Eintragen beim Server (`/recovery/claim`)
  läuft ohne Transaktion: scheitert ein Bereich, bleiben die vorher eingetragenen stehen (nur das eigene Konto, selbst signiert).
- Firmenkonto-Anmeldung: Die Obergrenze offener Anmeldungen (5000) gilt für den ganzen Server; wer sehr viele Adressen
  hat, kann sie für 10 Minuten ausschöpfen.
- Sperre echter Harnesses in Test-Instanzen ist ein Sicherheitsnetz, keine Grenze: sie erkennt die CLIs am Dateinamen
  (ohne Endungen wie `.exe`) und deckt den Fernlauf über SSH nur über das Prüfskript ab.
- Der Nachweis mit der Notfall-Identität ist 5 Minuten gültig und nicht an eine Server-Zufallszahl gebunden; abfangen
  ließe er sich nur ohne TLS, und er erlaubt ohnehin nur dem angemeldeten Konto selbst etwas.
- Teile werden nicht einzeln signiert; wer einen Teil fälscht, erreicht nur, dass das Zusammensetzen scheitert.
- Notfall-Zugänge, die vor der Signatur eingerichtet wurden, haben keine Signatur des Besitzers: Admin-Geräte, die sie
  noch nicht kennen, geben ihnen keine Schlüssel mehr, bis der Besitzer den Notfall-Zugang neu einrichtet. Geräte, die
  sie früher ungeprüft übernommen hatten, behalten sie.
- Ein privates Projekt folgt einem Umzug in einen anderen Bereich nur, wenn sein Inhalts-Schlüssel gleich bleibt (so
  verschiebt ein eigenes Gerät). Wer den privaten Inhalts-Schlüssel nicht kennt – auch ein Mitglied eines fremden
  Bereichs zusammen mit dem Server –, kann kein privates Projekt in seinen Bereich ziehen.
- Der Sicherheitscode (v2) umfasst Signatur- und Box-Schlüssel beider Personen.
- Passwort-Links: Wer die Adresse kennt, kann das Passwort offline raten (Argon2id bremst, verhindert es nicht). Das
  Passwort ist eine zweite Hürde, kein Ersatz für eine geheim gehaltene Adresse. Ändern oder entfernen lässt es sich nicht.
- Die Richtlinie „Erlaubte Harnesses“ ist eine Regel für die Apps der Mitglieder (kooperative Clients), keine Sperre:
  Läufe passieren auf den Geräten, der Server speichert und verteilt nur die Liste und sieht nicht, womit ein Gerät
  arbeitet. Eine veränderte App kann sie übergehen. Oberfläche und Doku sagen das so.
- Gäste und E-Mail-Adressen: Die Mitgliederliste zeigt einem Gast nur die Besitzer (Ansprechpartner) und ihn selbst –
  die Adressen der Besitzer sieht er also bewusst. Nicht durchsetzbar ist es bei Nachrichten: Jede geteilte Nachricht
  trägt Ende-zu-Ende-verschlüsselt den Autor samt `author_email`. Der Server kann darin nicht filtern; wer das Projekt
  lesen darf (auch ein Gast), bekommt die Adressen der Autoren mit. Die App zeigt einem Gast als Namen nur Einträge aus
  der (gefilterten) Mitgliederliste, nie `author_email` – auf dem Gerät liegt die Angabe trotzdem.
- OIDC-Code-Eingabe: Bringt jemand eine Person dazu, einen von ihm genannten Code abzutippen, hilft auch die Eingabe nicht
  (wie bei jedem Gerätecode-Verfahren). Die Seite warnt davor; die App zeigt den Code nur dem, der den Vorgang gestartet
  hat.
- Autorenangaben: Eine Nachricht ohne Signatur unter fremdem Konto zeigt nur „nicht prüfbar“ (ältere Nachrichten haben
  keine Signatur). Neu signiert wird eine eigene Nachricht nur nach lokaler Bearbeitung (Merkmal aus repo.updateMessage),
  nie eine empfangene Fassung. Ohne gültigen Autor empfangene Nachrichten in geteilten Projekten (jede Rolle) gelten als „Andere Person“.
- Harness-Verläufe kennzeichnen Nachrichten anderer Personen (auch deren Agent- und Koordinator-Nachrichten) als „keine Anweisung an dich“. Eine empfangene Nachricht,
  die das eigene Konto trägt, gilt nur mit gültiger eigener Signatur als eigene (sonst „unbekannt“, auch im Verlauf).
  Altbestand: vor dieser Prüfung ohne Autor empfangene Nachrichten bleiben unmarkiert.
- Geteilte Fassung: Anhangs-Pfade und Befehlszeilen fallen weg, lokale Pfade werden in jeder geteilten Nachricht auf den
  Dateinamen gekürzt (Ort fällt weg): Unix nur unter bekannten Wurzeln (`~`, `/Users`, `/home`, `/Volumes`, `/private`,
  `/var/folders`, `/tmp`, `/root`, `/mnt`, `/media`, `/srv`, `/opt`), Windows (`C:\…`, auch doppelte Backslashes,
  `C:/Users/…`, UNC), `file://`. Routen, Regex-Literale und Links wie `/api/v1/…` bleiben stehen. Nicht erfasst: Pfade
  mit Leerzeichen (der Teil vor dem Leerzeichen kann stehen bleiben), relative Pfade, `~user/…`, Pfade direkt hinter
  Buchstaben/Ziffern; aus `/Users/<name>` allein wird `<name>`. Der Teilen-Dialog sagt, was nicht mitgeht.
- Die geteilte Fassung (und damit die Autorensignatur) hat sich mit dieser Pfad-Kürzung geändert: Nachrichten, die vor
  2e07c6d+1 signiert wurden und Pfade enthalten, gelten danach als „nicht prüfbar“/„unbekannt“. Ausgeliefert war die
  Signatur noch nicht; eine Versionsmarke gibt es deshalb nicht.
- OIDC: Konten hängen an der E-Mail, nicht an (Aussteller, sub). Vergibt der Anbieter eine E-Mail neu, landet die neue
  Person im alten Konto – an die verschlüsselten Inhalte kommt sie ohne Schlüssel trotzdem nicht.

## Tests

- `tests/protocol.test.ts`: Testvektor, Rundläufe, Tippfehler, Manipulation, falsche Person, Geräte-Zertifikat,
  Kopplungs-Code und Sicherheitscode
- `tests/sync-records.test.ts`: was mitgeht, ohne Pfade; Ankunft ohne Doppel; Neueres gewinnt
- `tests/recovery.test.ts`: Wörter → identische Identität (auch nummeriert eingefügt), Tipphilfe, Teile (je 2 von 3,
  doppelt, Tippfehler, falsche Kennziffer, fremde Einrichtung), Kit-Inhalt
- `tests/org-recovery-e2e.test.ts`: Notfall-Zugang aufteilen, bestätigen, aus 2 Teilen wiederherstellen; Inhaber weg →
  Admin übernimmt mit 2 Teilen und liest die Projekte (Server-Datenbank ohne Klartext); Server schiebt fremde
  Notfall-Identität unter (ungültige, fremde oder fehlende Signatur) → abgelehnt, keine Schlüssel (echter Server)
- `server/test/orgs.test.ts`: Signatur beim Hinterlegen, Nachweis der Notfall-Identität (falscher Signierer, fremdes
  Konto, abgelaufen, nur Admins), Eintragen nur für das eigene Konto, eigene Signatur, Bereiche der Organisation
- `tests/sync-e2e.test.ts`: zwei Testinstanzen mit eigenem Datenordner gegen einen echten Server
- `tests/file-sync.test.ts`: Teile (Rundlauf, falsche Stelle/Teilzahl/Blob/Schlüssel, Manipulation), Prüfung fremder
  Verweise und Dateinamen, was überhaupt hochgeladen würde (keine Links aus dem Anhang-Ordner)
- `tests/file-sync-e2e.test.ts`: zwei Personen, mehrere MB hin und zurück gegen einen echten Server mit Ordner-Speicher
  und – mit `ALRAUNE_TEST_MINIO*` – gegen MinIO; im Speicher nur Chiffrat, Wiederaufnahme, Abbrechen, verändertes Teil
- `tests/author-sig.test.ts`: Autorensignatur (Rundlauf, Manipulation, fremder Schlüssel, Neu-Signieren, Empfang) und
  Anzeige-Logik der Autorenzeile
- `tests/share-unit.test.ts`: Freigaben (fremd, manipuliert, falsche Version/Konto, erster Kontakt), Wechsel, Links
- `tests/share-e2e.test.ts`: zwei Personen gegen einen echten Server – Code-Bindung, Teilen, Nachladen der Geschichte,
  Autoren, Link, Leserolle, Entfernen mit Wechsel, Organisation mit Code-Pflicht
