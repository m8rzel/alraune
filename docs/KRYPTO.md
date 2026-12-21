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
  bei Gleichstand entscheidet die Prüfsumme. Der Zeitpunkt liegt immer nach dem der hier bekannten Fassung desselben
  Datensatzes (+1 ms, `clock.ts`), damit eine nachgehende Geräte-Uhr keine eigene Änderung verlieren lässt;
  eingetroffene Zeitpunkte gelten bis 400 Tage voraus (eine vorgehende Uhr bricht so den Abgleich der anderen nicht). Geholt wird vor dem Senden, damit eine Änderung vom anderen Gerät nicht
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
| `meta` | Y.Map | `kind` (`doc`/`design`/`page`), `title`, `mode`, `format` (Seite: `markdown`/`html`/`pdf`) | je Feld gewinnt eine Fassung |
| `text` | Y.Text | Markdown des Docs; Text einer Seite (Markdown, HTML) | zeichengenau |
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

Eintrags-Kennung: `yjs-a` + Artefakt-Marke + base64url(BLAKE2b-128(`<doc>\n` ‖ Update, Schlüssel = Inhalts-Schlüssel)).
Am Präfix erkennt der Server verdichtbare Einträge – und damit, dass es sich um eine Änderung an einem Doc/Design handelt.
Die Marke (Abschnitt „Rechte je Artefakt“) zeigt ihm, welche Einträge zum selben Doc/Design gehören, nicht zu welchem.
Ältere Fassungen ohne Marke (`yjs-` + Hash) bleiben gültig.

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

**Einfache Seiten** (`kind: 'page'`, Code `collab-local.ts` `pageSource`/`writePage`): Markdown-Artefakte, einzelne
HTML-Seiten (ohne Design-Ordner) und PDFs aus einem eigenen Versionsordner gehen unter derselben Kennung wie ein Design
mit (`design:<artefakt-id>`) – gleiche Marke, gleiche Rechte, für den Server nicht zu unterscheiden. Markdown und HTML
als `text` (höchstens 2 MB, sonst bleibt die Seite auf dem Gerät), PDFs als genau ein Eintrag in `assets` (Verweis wie
bei Design-Dateien: Blob, Schlüssel, Größe, SHA-256; Datei verschlüsselt in Teilen über den Blob-Weg). Beim Schreiben
gilt: eine Seite ersetzt nie ein Artefakt anderer Art oder anderen Formats mit derselben ID (auch kein Design); ein
PDF-Inhalt mit mehr als einer Datei, einem Pfad mit Ordner oder einer anderen Endung als `.pdf` wird verworfen. Eine
HTML-Seite darf anderswo zum Design umgewandelt werden (dann gilt der Design-Inhalt). Nebendateien einer HTML-Seite
gehen nicht mit.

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

Angehängte Dateien gehen getrennt als verschlüsselte Blobs mit (Abschnitt „Angehängte Dateien“), ebenso Bilder und
andere Dateien von Designs (Abschnitt „Dateien von Designs“).

## Rechte je Artefakt (Docs, Designs, Whiteboards)

Code: `server/src/rights.ts`, `src/main/sync/engine.ts` (Abschnitt „Rechte je Artefakt“), `src/main/sync/artifact-guard.ts`,
Oberfläche `src/renderer/src/components/share/ArtifactRights.tsx`. Vertrag: `packages/protocol/src/wire-share.ts`.

Was sich ehrlich durchsetzen lässt – und was nicht:

| Wunsch | Wie | Wer setzt es durch |
|---|---|---|
| Mitglied darf ein Doc/Design nur lesen oder kommentieren | Einschränkung je Artefakt-Marke und Konto (oder `*`) | **Server** (lehnt das Schreiben ab) + Empfänger prüfen die Marke |
| Mitglied soll ein Doc gar nicht sehen | geht im selben Projekt **nicht** | – (alle Mitglieder haben den Inhalts-Schlüssel des Projekts) |
| Gast sieht nur ein bestimmtes Artefakt | Lese-Link dieses Artefakts oder ein eigenes Projekt mit nur diesem Artefakt teilen | Kryptografie (eigener Schlüssel) |

- **Artefakt-Marke** = base64url(BLAKE2b-128(`alraune-artifact-v1\n` + Objekt-ID + `\n` + `doc:<id>`/`design:<id>`)), ohne
  Schlüssel, damit sie Schlüsselwechsel übersteht. Die IDs sind zufällig (`newId`, 12 Zeichen aus 62, ~71 Bit), der Server
  kann die Marke also nicht auf ein bekanntes Doc zurückführen. Sie steht in der Eintrags-Kennung, die in der AAD liegt
  (`<objekt-id>/<eintrag-id>`): der Server kann sie nicht unbemerkt austauschen.
- **Server**: `object_rights (object_id, tag, account_id, role)`; owner/admin legen fest, sind selbst nie eingeschränkt,
  nur Einschränkungen nach unten (`viewer`, `commenter`). Beim Anhängen und Verdichten: Kennung mit gesperrter Marke →
  403; Yjs-Kennung **ohne** Marke von einem Konto, das irgendwo im Projekt eingeschränkt ist → 403 (sonst ließe sich die
  Sperre mit dem alten Format umgehen). Verdichten prüft Momentaufnahme **und** jede zu löschende Kennung.
- **Empfänger** (`applyEntry`): Eine Marke muss zum Doc im entschlüsselten Inhalt passen, sonst wird der Eintrag verworfen –
  so kann ein eingeschränktes Mitglied nicht unter der Marke eines freien Artefakts in ein gesperrtes schreiben (der
  Server sieht den Inhalt nicht). Einträge ohne Marke bleiben gültig (ältere Geschichte, ältere Apps).
- **Eigenes Gerät**: Die Engine holt die Rechte bei jedem Abgleich (`GET /v1/objects/:id/rights`), übernimmt lokale
  Änderungen gesperrter Docs nicht ins Yjs-Dokument, sendet nichts davon und verdichtet sie nicht. Doc-Editor, Design-Editor
  und Whiteboard zeigen „Nur lesen“/„Nur kommentieren“ und sind schreibgeschützt; Speichern sperrt auch der Hauptprozess
  (`saveDoc`, `changeDesign`, Version hochladen/wiederherstellen, Umbenennen – also auch Agenten über MCP).

Grenzen:

- Nur das Bearbeiten wird eingeschränkt. Wer das Projekt hat, kann jedes Doc darin lesen.
- „Nur kommentieren“ lässt Kommentare durch (eigene Kennung, Abschnitt „Kommentare an Docs und Designs“), „Nur lesen“
  sperrt auch sie.
- Der Server erfährt, welche Einträge zum selben Artefakt gehören (Anzahl und Zeitpunkte der Änderungen je Artefakt).
- Durchsetzung beim Server: Ein Betreiber, der mit einem eingeschränkten Mitglied zusammenarbeitet, kann die Sperre
  übergehen (Einträge ohne Marke werden von Empfängern angenommen). Gegen ein Mitglied allein hilft die Sperre.
- Prüfung und Schreiben sind nicht in einer Transaktion: Ein Eintrag, der gleichzeitig mit dem Setzen der Einschränkung
  eintrifft, kann noch durchgehen.
- Wirksam auf einem Gerät nach dessen nächstem Abgleich; bis dahin gemachte lokale Änderungen bleiben im Ausgang (gehen
  hinaus, sobald die Einschränkung aufgehoben ist) bzw. werden vom nächsten eintreffenden Stand als neue Version
  überdeckt (Verlauf bleibt).

## Kommentare an Docs und Designs

Code: `src/main/sync/comments.ts` (Datensätze, Signatur, Prüfen/Übernehmen), `src/main/sync/engine.ts` (Abschnitt
„Kommentare“, `applyEntry`), Server `server/src/rights.ts` (`checkSpaceWrite`, `checkArtifactWrite`), Vertrag
`packages/protocol/src/wire-share.ts` (`COMMENT_ENTRY_PREFIX`).

Kommentare (Doc-Kommentare am Zitat, Design-Pins am Board, Whiteboard-Pins auf der Leinwand, Pins an einfachen Seiten,
Antworten) gehen als **gewöhnliche Datensätze** ins Log – nicht
über Yjs: Yjs-Einträge sind für den Server undurchsichtig, er könnte „nur kommentieren“ dort nicht von „bearbeiten“
unterscheiden, und Autor, Signatur und „zuletzt gewinnt“ gibt es für Datensätze schon (wie bei Nachrichten).

- **Drei Arten** je Kommentar, jede mit eigener Kennung (`<art>:<kommentar-id>`, zuletzt hochgeladene Fassung gewinnt):
  `comment` (Text, Version, Zitat bzw. Pin, Antwort-auf, Art `user`/`harness`, Autor-Konto und -E-Mail),
  `comment-state` (erledigt/offen, Notiz, wer es gesetzt hat), `comment-del` (Löschvermerk, wer gelöscht hat).
  Gesammelte, noch nicht gesendete Kommentare (Entwürfe) gehen nicht mit; Zustellung an Threads/Chat bleibt je Gerät.
- **Eintrags-Kennung** = `cmt-a` + Artefakt-Marke (22) + base64url(BLAKE2b-128(Datensatz-Schlüssel, Inhalts-Schlüssel)).
  Der Server sieht daran nur: Kommentar an Artefakt X (Marke), nicht Text, Autor oder Stelle.
- **Server**: owner/admin/editor dürfen anhängen; **commenter/guest des Bereichs nur `cmt-`-Einträge** (sonst 403);
  viewer nichts. Eine Einschränkung `viewer` an der Marke (für das Konto oder `*`) sperrt auch Kommentare (403),
  `commenter` sperrt nur Yjs. Verdichten löscht nie Kommentare (kein `yjs-`-Präfix).
- **Signatur** (geteilte Bereiche): Ed25519 mit dem Identitäts-Schlüssel über
  `alraune-comment-v1
<art>
<signierer>
` + BLAKE2b-256(kanonisches JSON ohne `sig`); Signierer = Autor (`comment`)
  bzw. wer Status/Löschvermerk gesetzt hat. Gestempelt wird vor dem Senden: Kommentare ohne Autor sind hier entstanden
  (oder kamen im privaten Bereich von eigenen Geräten) und bekommen das eigene Konto; lokal geänderte eigene werden neu
  signiert, fremde nie.
- **Empfänger** (`applyEntry` → `applyComment`), jeder Punkt verwirft den Eintrag:
  - `cmt-`-Kennung ⇔ Kommentar-Datensatz: unter der Kennung gilt nichts anderes (sonst schriebe ein Kommentierender
    Nachrichten oder Yjs), Kommentar-Datensätze gelten nur unter ihr;
  - Marke ≠ Marke des Docs/Designs im Inhalt (sonst Kommentar an einem „Nur lesen“-Artefakt unter fremder Marke);
  - Form (Längen, IDs, Doc-Schlüssel), Projekt;
  - Signierer unbekannt (Schlüssel: per Code bestätigt → auf dem Gerät bekannt → Mitgliederliste mit passender
    Identitäts-Kennung) oder Signatur falsch;
  - `comment` an einer bekannten ID mit anderem Autor (niemand übernimmt oder ändert fremde Kommentare), an einem anderen
    Doc, oder Antwort auf einen Kommentar eines anderen Docs;
  - `comment-del` von jemandem, der weder Autor noch owner/admin des Bereichs ist (Rolle laut Mitgliederliste).
  Whiteboard-Pins stehen unter der Board-Kennung `_wb` (x/y auf der Leinwand, Element-ID als Anker), Seiten-Pins unter
  `_page` – beides am Schlüssel `design:<artefakt-id>`, Prüfungen wie oben.
  Pins, die mit ihrem Element wandern, tragen den Versatz im ohnehin signierten Feld `anchor`: `<element-id>@<rx>,<ry>`
  (Zehntausendstel von Breite/Höhe des Elements beim Setzen, berechnet im Hauptprozess aus der echten Lage, nicht vom
  Aufrufer übernommen; `src/shared/whiteboard.ts`). Kanonische Form, Signatur-Präfix `alraune-comment-v1` und Formprüfung
  bleiben unverändert – es gibt kein neues Feld und keine neue Version; ältere Geräte speichern den Anker als Text und
  zeigen den Pin an x/y (Stelle beim Setzen). Die angezeigte Lage wird aus Element + Versatz abgeleitet; Verschieben oder
  Vergrößern eines Elements erzeugt daher keinen neuen Kommentar-Datensatz. Ein Mitglied kann über den Anker nur die
  Anzeige seines eigenen (signierten) Pins beeinflussen.
  Fehlt das Doc/Design/die Seite noch (es kommt per Yjs später im selben Abgleich), wartet der Eintrag (`sync.pendingComments`,
  höchstens 2000) und wird nach dem nächsten Übernehmen erneut angewendet.
- **Eigenes Gerät**: Kommentieren, Antworten, Erledigen sperrt der Hauptprozess bei „Nur lesen“ (`assertCanComment`);
  Ändern nur eigene, Löschen eigene oder als owner/admin (`commentAuthority`). Kommentare an „Nur lesen“-Artefakten gehen
  nicht hinaus (sonst bekäme der ganze Stapel 403). commenter/guest/viewer im Bereich gelten für jedes Doc/Design als
  „Nur kommentieren“ bzw. „Nur lesen“ (Hinweis im Editor, Speichern gesperrt).
- **Nur Speicher**: dieselben Datensätze und Kennungen; ohne Autor und Signatur (nur eigene Geräte).

Grenzen:

- Der Server sieht, an welchem Artefakt (Marke) wie oft und wann kommentiert wird, nicht Text, Stelle oder Autor.
- Das Löschrecht von owner/admin stützt sich auf die Rollen der Mitgliederliste vom Server – ein Betreiber kann einem
  Mitglied so Löschen fremder Kommentare ermöglichen (nicht Schreiben unter fremdem Namen).
- Erledigen/Wieder öffnen darf jedes Mitglied, das kommentieren darf; der Status zeigt, wer es zuletzt gesetzt hat.
- Kommentare eines Mitglieds, dessen Schlüssel das Gerät (noch) nicht kennt – Mitgliederliste nicht erreichbar, Mitglied
  inzwischen entfernt –, werden nicht verworfen, sondern getrennt geparkt (höchstens 300, damit erfundene Kennungen keine
  echten Wartenden verdrängen) und bei jedem Abgleich erneut geprüft; bleibt der Schlüssel unbekannt, bleiben sie
  unsichtbar. Eine falsche Signatur dagegen wird verworfen.
- Gäste bekommen vom Server in der Mitgliederliste nur die Besitzer; die Signaturschlüssel und Rollen aller Mitglieder holt
  die App getrennt über `GET /v1/spaces/:space/signers` – ohne E-Mail-Adressen und ohne Schlüssel zum Verschlüsseln
  (nur Kennung und Signaturschlüssel), nur für Mitglieder. Der Gast erfährt damit, dass es weitere
  Mitglieder gibt und welche Rolle sie haben, nicht wer sie sind (Adressen nur, wenn ein Kommentar sie mitbringt).
- Versionsnummern am Kommentar sind die des schreibenden Geräts (Versionen zählt jedes Gerät selbst).
- Einzelne HTML-Seiten, Markdown- und PDF-Artefakte (keine Designs) gehen nicht mit – ihre Pins auch nicht.
  Whiteboards haben kein Kommentar-Werkzeug; Kommentare daran (z. B. über Agenten) gehen wie bei Designs mit.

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
Anhang-Ordner der App liegen (`<Datenordner>/attachments/…`, so legt „Anhängen“ sie ab), höchstens 20 je Nachricht
(keine feste Größengrenze, siehe unten), und nur in Projekten, die abgeglichen oder geteilt werden. Nie: Projektordner, Ergebnis-Dateien, Dateien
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
- Größe: keine feste Grenze der App. Senden und Holen lesen bzw. schreiben Teil für Teil (ein Lesepuffer, je Teil ein
  Chiffrat), Prüfsummen laufen als Strom; im Speicher liegt nie die ganze Datei. Technische Grenze: 10 000 Teile je Datei
  (Server, `BLOB_MAX_PARTS`), bei 4 MB gut 40 GB – darüber „Bleibt auf diesem Gerät“; ein Verweis mit mehr Teilen wird
  beim Empfang verworfen. Der Server setzt Grenzen nur, wenn sie gewollt sind: gehostet je Stufe (`limits.fileBytes`,
  verglichen mit dem Klartext = Chiffrat − 40 Byte je Teil; Free 100 MB), selbst betrieben nur `BLOB_MAX_BYTES`
  (Standard: keine). Das Kontingent je Konto (`QUOTA_BYTES` bzw. Speicher der Stufe) gilt unabhängig davon.
  Bei der Stufen-Grenze kann ein Uploader durch übertrieben viele Teile höchstens 40 Byte je Teil (bei 10 000 Teilen
  rund 400 KB) über die Grenze schmuggeln; das Kontingent zählt die echte Größe.

## Dateien von Designs

Bilder, Schriften, Stile und andere Dateien, die Boards per relativem Pfad nutzen (`<img src="hero.png">`,
`../assets/logo.svg`) und im Versionsordner des Designs liegen, gehen beim gemeinsamen Bearbeiten mit
(`src/main/sync/design-assets.ts`, Regeln `src/shared/design-assets.ts`). Verschlüsselung, Teile, Zusatzdaten,
Hochladen, Holen, Wiederaufnahme und Kontingent genau wie bei angehängten Dateien (derselbe Blob-Weg, FileSync).

- Erfassen (vor dem Senden eines Projekts): alle Dateien im Versionsordner außer `design.json`, `index.html` und HTML
  (Boards gehen über den Yjs-Text); keine symbolischen Links, nichts Verstecktes. Neue/geänderte Dateien (Größe und
  Änderungszeit) werden in den Zwischenspeicher `<Datenordner>/design-assets/<projekt>/<sha256>` kopiert, dort gehasht
  und – wenn der Inhalt im Projekt noch keinen Blob hat – mit frischem Schlüssel und **zufälliger** Blob-Kennung
  hochgeladen. Die SHA-256 ist nur lokal die Kennung (gleicher Inhalt unter mehreren Pfaden oder in mehreren Designs
  desselben Projekts → ein Blob, ein Upload; Geholtes wird nie erneut hochgeladen). Der Server kann so keine Vermutung
  „Objekt X enthält Datei Y“ bestätigen.
- Im Yjs-Inhalt des Designs (Map `assets`, verschlossen wie jeder Yjs-Eintrag) steht je Pfad nur der Verweis
  `{b, k, s, h, p}`: Blob, Schlüssel, Größe, Prüfsumme, Teilgröße. Ein Löschen der Datei geht als Löschen des Verweises mit.
- Empfang: Verweise aus fremder Hand werden beim Lesen geprüft (`cleanAssetRefs`): Pfad relativ, höchstens 6 Teile und
  240 Zeichen, jeder Teil beginnt mit Buchstabe/Ziffer (also kein `.`, `..`, nichts Verstecktes), kein `/` am Anfang,
  kein `\`, `:` oder Steuerzeichen, NFC-normalisiert, nur erlaubte Endungen (Bilder, Schriften, css/js/json/csv/txt/md/
  pdf, Audio/Video; nie HTML, nie `design.json`/`index.html`), Pfade, die sich nur in Groß-/Kleinschreibung
  unterscheiden, nur einmal. Beim Ablegen zusätzlich: Ziel muss im Versionsordner liegen, kein vorhandener Teil des
  Wegs darf ein symbolischer Link sein (`safeAssetTarget`). Erst daneben schreiben, dann umbenennen.
- Holen: in den Zwischenspeicher (Prüfsumme wie bei Anhängen), dann an die erwartete Stelle im aktuellen
  Versionsordner. Bis dahin liefert die Vorschau (`leitstand-artifact://`) für erwartete Bilder einen Platzhalter
  („Bild wird übertragen …“) statt 404. Neue Versionen (lokal bearbeitet oder aus dem Abgleich) nehmen die Dateien
  der bisherigen Version mit.
- Grenzen: 30 MB je Datei (eigene Grenze der Designs, nicht die der Anhänge), 200 Dateien und 200 MB je Design (beim Senden wie beim Empfang, in fester Reihenfolge nach
  Pfad). Größeres bleibt auf dem Gerät und steht als „Bleibt auf diesem Gerät“ in der Übersicht der Übertragungen.
- Lokal: Prüfsummen und Verweise samt Datei-Schlüssel in `sync_design_assets` (wie `sync_files`); nicht in der
  Übergabe an ein neues Gerät, nicht im Versionsordner (ein ZIP-Export enthält keine Schlüssel).
- Grenzen: Eine im Abgleich gelöschte Datei bleibt als Blob beim Server (zählt weiter zum Kontingent, kein Aufräumen).
  Ein Mitglied mit Schreibrecht kann jede Datei eines geteilten Designs ersetzen (wie Board-HTML).

## Was der Server sieht

- Konto: E-Mail-Adresse, öffentliche Schlüssel, Zeitpunkt der Anlage
- Geräte: Namen (vom Nutzer gewählt, z. B. „MacBook“), Zertifikate, letzter Kontakt
- Bereiche und Mitgliedschaften samt Rollen
- Objekte: Art (Projekt …), Zeitpunkte, Größen, Anzahl der Einträge
- Angehängte Dateien: Größe des Chiffrats, Teilzahl, Projekt und hochladendes Konto (nicht Name oder Inhalt)
- Wer wann wie viel geschrieben hat
- Welche Yjs-Einträge zum selben Doc/Design gehören (Artefakt-Marke, nicht welches) und Einschränkungen je Marke und Konto
- Dass ein Eintrag ein Kommentar ist und zu welcher Marke er gehört (`cmt-`-Kennung) – nicht Text, Stelle, Autor, ob
  Antwort, Erledigt oder Löschvermerk

Nicht sichtbar für ihn: Namen und Titel, Inhalte, Nachrichten, Dateinamen und Schlüssel.

Konto-Seiten im Web (`/konto`, gehosteter Dienst): Passkeys speichert der Server nur als öffentlichen Schlüssel
(SPKI) samt Signaturzähler; sie melden ausschließlich auf den Konto-Seiten an und berühren den Personen-Schlüssel
(24 Wörter) nicht – wer nur einen Passkey hat, kommt an Abo, Export und Löschen, aber an keinen Klartext. Der Export
dort enthält deshalb nur Chiffrat (Log-Einträge, verschlossene Namen, verpackte Schlüssel, Blobs); lesbar macht ihn
nur die App mit den Schlüsseln. Konto löschen entfernt die Server-Daten; Kopien auf den Geräten und bei Personen, mit
denen geteilt wurde, bleiben – das liegt außerhalb dessen, was ein Server löschen kann.

Löschfrist: Konto löschen merkt zuerst vor (Karenzzeit `ACCOUNT_DELETE_GRACE_DAYS`, Standard 14 Tage; 0 = sofort).
Während der Karenzzeit liegen alle Server-Daten unverändert da (Chiffrat wie zuvor), das Konto ist aber für die App
gesperrt; nach Ablauf löscht der Aufräum-Lauf Datenbank-Zeilen und Blobs endgültig (etwa eine Minute später), in
Sicherungen bleiben sie bis zum Ende von deren Aufbewahrung. Wer an die Browser-Sitzung (E-Mail-Postfach oder Passkey)
kommt, kann eine Löschung vormerken oder zurücknehmen, aber nichts entschlüsseln; jede Vormerkung und jedes
Zurücknehmen geht per Mail an die Adresse des Kontos.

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
- **Docs und Designs im Lese-Link** (`src/main/sync/link-content.ts`): dieselbe Hülle; `scope: 'doc' | 'design'` für einen
  Link nur mit einem Doc bzw. Design, beim ganzen Projekt kommen `docs` und `designs` neben die Threads. Docs als
  Markdown (lokale Pfade gekürzt), Designs als Manifest-Auszug (Name, Gruppe, Maße, Lage; bei Whiteboards die Elemente
  und eine fertige skriptfreie Seite) plus Board-HTML. Grenzen: die Momentaufnahme höchstens **3 000 000 Byte** JSON
  (verschlossen base64 knapp 4 MB, unter `MAX_ENTRY_BYTES` des Servers); eigene Bilder eines Boards (relative Adresse,
  nur innerhalb des Versionsordners, keine Verknüpfungen, nur png/jpg/gif/webp/avif/svg) werden als `data:` eingebettet,
  je Bild höchstens **256 KiB**, alle Bilder eines Links zusammen höchstens **1 MiB**; darüber, bei fehlenden Dateien und
  sobald die Momentaufnahme mit Bildern zu groß wäre (zweiter Versuch ganz ohne Bilder), ein Platzhalter „Bild nicht im
  Link“ (Zahl in `imagesOmitted`). Passt auch das nicht, lehnt die App das Anlegen mit Hinweis ab („nur einen Thread,
  ein Doc oder ein Design teilen“). Bilder von fremden Adressen bleiben im HTML stehen, lädt die Web-Ansicht aber nie
  (CSP). `openLink` prüft die Form von `docs`/`designs` wie die der Threads.
- **Einzelnes Artefakt im Lese-Link** (`src/main/sync/link-artifact.ts`, `scope: 'artifact'`, Feld `artifact`): dieselbe
  Hülle, nur das eine Artefakt, nichts sonst aus dem Projekt. HTML-Seiten ohne Skripte (script/noscript/base, on…-Handler,
  `javascript:`-Adressen entfernt), eigene Stylesheets (nur Versionsordner, keine Verknüpfungen, zusammen höchstens
  512 KiB) und Bilder (Grenzen wie bei Boards) eingebettet. PDF und Bilder als base64, Datei höchstens **2 200 000 Byte**
  (base64 knapp 2,94 MB, unter der Grenze der Momentaufnahme); darüber lehnt die App mit Größe ab. PDF nur mit Anfang
  `%PDF-`. `openLink` prüft die Form: Art aus einer festen Liste, Bilder nur mit Bild-MIME-Typ, PDF nur `application/pdf`.
  Live- und Skriptseiten: erfasster DOM-Stand (Eingabewerte, Canvas als Bild, CSSOM-Stile) aus der Vorschau oder einem
  unsichtbaren Fenster; danach werden Skripte trotzdem entfernt. Der Stand einer Live-Seite enthält, was ihre Connectors
  geladen haben – der Dialog sagt das vor dem Anlegen. „Link folgt der neuesten Version“ lädt nur auf dem anlegenden
  Gerät neu hoch (Schlüssel bleiben dort), gleiche Adresse und gleicher Schlüssel.
- **PDF in der Web-Ansicht**: `blob:`-Adresse mit festem Typ `application/pdf` im Rahmen, gezeigt vom PDF-Betrachter des
  Browsers. Die CSP erlaubt dafür `frame-src blob:` und `object-src blob:` – keine fremden Adressen. Board-Rahmen ohne
  Skripte können keine `blob:`-Adressen erzeugen.
- **Board-HTML in der Web-Ansicht** ist fremder Inhalt im Origin des Servers. Es läuft nur in `<iframe sandbox="">`
  (leere Liste: keine Skripte, undurchsichtiger eigener Origin, keine Formulare, Pop-ups oder Navigation nach oben) mit
  `srcdoc` (nichts wird nachgeladen; `server/web/board-frame.js`). Der Rahmen erbt die CSP der Seite: Inline-Skripte und
  Event-Handler sind auch dadurch gesperrt, `frame-src blob:` verhindert fremde eingebettete Seiten. Damit Boards
  aussehen wie gestaltet, erlaubt die CSP Inline-Stile (`style-src 'unsafe-inline'`) und `data:` für Bilder und Schriften
  – nie für Skripte, nie fremde Adressen. Rest-Risiko: CSS-Tricks im Board können das Aussehen der Vorschau verfälschen,
  aber nichts ausführen oder nach außen senden. Ohne die Option „Skripte ausführen“ sind interaktive Prototypen in der
  Web-Ansicht nur ein Standbild.
- **Seiten und Boards mit Skripten im Lese-Link** (Option „Skripte ausführen“ pro Link, beim Anlegen Standard an; Liste
  `share.linkScripts` in den Einstellungen des anlegenden Geräts, gilt auch für Aktualisieren und Folgen; Links von
  vor der Option bleiben ohne Skripte; nach dem Anlegen nicht umschaltbar – dafür neuen Link anlegen). Mit Option
  behält eine HTML-Seite ohne Live-Laufzeit ihre Skripte (eigene Skriptdateien aus dem Versionsordner eingebettet, keine
  Verknüpfungen, zusammen höchstens 1 MiB, `<base>` entfernt; bei Boards aus dem Board-Ordner; fremde `src` bleiben stehen und laden über https), Feld
  `artifact.scripts` bzw. `design.scripts`. Die Web-Ansicht zeigt sie in `<iframe sandbox="allow-scripts">` – **ohne**
  `allow-same-origin`, `allow-top-navigation`, `allow-popups`, `allow-forms`, `allow-modals` – mit der Rahmenseite
  `/l/assets/frame.html` (`scriptFrame` in `server/web/board-frame.js`). Sie hat eine eigene CSP (`FRAME_CSP` in
  `server/src/share-routes.ts`) wie die Vorschau der App (`OPEN_CSP`): Inline-Skripte, `data:`/`blob:`, `unsafe-eval`,
  WebAssembly und alles über `https:` (Bibliotheken von CDNs wie three.js, Schriften, Bilder, Netz – seit 21.12.2026 auf
  Marcels Wunsch, damit Designs mit beliebigen Bibliotheken laufen), aber keine Rahmen, `form-action 'none'`,
  `base-uri 'none'`, `frame-ancestors 'self'` und `X-Frame-Options: SAMEORIGIN`. Die Seite der Web-Ansicht selbst erlaubt
  dafür nur `frame-src 'self' blob:`. Den Inhalt schreibt die Rahmenseite per `document.write`, nachdem sie ihn genau
  einmal per `postMessage` vom einbettenden Fenster bekommen hat (Absender über `e.source` geprüft; die Web-Ansicht
  schickt nur an `contentWindow` dieses Rahmens). Die CSP der Antwort gilt für das geschriebene Dokument weiter.
  **Bedrohungsmodell:** Wer einen Link anlegt, gibt fremdem Code Ausführung beim Leser – im Browser des Lesers, in einem
  undurchsichtigen Origin (`origin` ist `null`). Er erreicht weder das DOM der Web-Ansicht noch deren Adresse mit dem
  Schlüssel im Fragment (die Adresse des Rahmens ist `/l/assets/frame.html` ohne Link-ID oder Schlüssel, Referrer ist
  aus), keine Cookies oder Speicher des Servers, keine Formulare, keine Navigation des Hauptfensters, keine Pop-ups.
  Was bleibt: Rechenzeit (eine Endlosschleife hängt den Rahmen), Netz über https (die Seite kann Inhalte der
  Momentaufnahme nach außen schicken und verrät dem Ziel die IP des Lesers – die Momentaufnahme hat der Leser ohnehin,
  der Schlüssel bleibt draußen) und Phishing-Optik innerhalb des Rahmens – die Web-Ansicht
  sagt darüber „Interaktiv wie in der App“. `postMessage` an das Elternfenster ist möglich; die Web-Ansicht wertet von
  dort nur die eine Bereit-Meldung aus. Live-Seiten (`alraune.json`, Connectors, Speicher, Fragen an Claude) laufen
  im Link nie: sie bleiben beim erfassten Stand ohne Skripte, mit Hinweis. Der Rahmen darf sich selbst auf andere
  Adressen des Servers navigieren (weiter in der Sandbox, ohne den Schlüssel): Link- und Konto-Seiten verbieten das
  Einbetten (`frame-ancestors 'none'`, `X-Frame-Options: DENY`), die API liefert nur JSON in den undurchsichtigen
  Rahmen, den die Web-Ansicht nicht ausliest. Server ohne die Fähigkeit `link-scripts` (`/v1/info`, auch wenn sie gerade
  nicht abrufbar ist) haben keine Rahmenseite: die App lädt für sie keine Skripte hoch und bleibt beim gerenderten Stand wie bisher.
- **Docs und Designs übernehmen**: Design-Manifeste laufen durch dieselbe Prüfung wie eigene (`parseManifest`: IDs,
  Maße, Elemente), höchstens 60 Boards zu je 2 MB; was sie nicht besteht, wird ausgelassen. Übernommene Docs tragen als
  Autor der Version `link`, übernommene Designs die Quelle „Link“ (Adresse ohne Schlüssel) – fremder Inhalt, nicht vom
  Nutzer dieses Geräts.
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

## Einzelne Stücke (Artefakt, Doc, Chat)

Code: `src/main/sync/pieces.ts`, Datensatz `src/main/sync/records.ts` (Feld `piece`), Tabelle `share_pieces`
(Migration `sync-5-share-pieces`), Oberfläche `components/share/ShareDialog.tsx` (`usePieceHull`).

Ein einzelnes Stück wird geteilt, ohne dass ein neuer Server-Weg oder ein neues Schlüsselmodell entsteht: Es bekommt ein
**eigenes Hüll-Projekt** (im Code `hull`; nicht die Chiffrat-Hülle aus „Hüllen“ oben) – ein gewöhnliches Projekt-Objekt mit eigenem Inhalts-Schlüssel, in dem nur dieses Stück liegt.
Die Hülle läuft durch denselben Weg wie jedes Projekt (privater Bereich → eigener geteilter Bereich bzw. Bereich einer
Organisation/eines Teams, Freigabe mit Signatur und Sicherheitscode, Rollen, Lese-Links, Entfernen mit Schlüsselwechsel).
Der Server sieht ein Objekt mehr und sonst nichts; dass es ein einzelnes Stück ist, steht nur im verschlüsselten
Projekt-Datensatz:

```
{ t: 'project', v: { id, name, color, instructions, created_at, updated_at, piece?: { kind: 'artifact' | 'doc' | 'thread', id, origin } } }
```

- `origin`: wo das Stück vorher lag (Projekt-ID oder `prj_inbox`). Ausgewertet wird es nur auf dem Gerät, das die Hülle
  angelegt hat, und für Hüllen aus dem eigenen privaten Bereich (`share_pieces.trusted`): dann steht das Stück dort, sonst
  unter „Ohne Projekt“. Geteilte Stücke stehen bei Empfängern und auf den eigenen anderen Geräten immer unter „Ohne
  Projekt“ – die Herkunft wählt der Absender, er könnte sein Stück sonst in ein Projekt einblenden, das beide haben. Sie
  bleibt trotzdem wörtlich im Datensatz (gleiche Prüfsumme).
- Ohne `piece` bleibt die Prüfsumme gewöhnlicher Projekte unverändert (kein erneutes Hochladen).
- **Nur beim Anlegen**: Ein Gerät übernimmt `piece` nur mit dem ersten Datensatz, der das Projekt anlegt. Eine spätere
  Fassung kann ein gewöhnliches (geteiltes) Projekt nicht nachträglich zur Hülle machen und so vor den anderen Mitgliedern
  verstecken. Feste Form: Art aus der Liste, IDs `[A-Za-z0-9_-]{1,80}`, Chats nur mit `origin = prj_inbox`.
- Hüll-Projekte stehen in keiner Projektliste (`projects.list`, Suche, Verschieben-Ziele); ein Chat in einer Hülle bleibt ein
  Chat ohne Projekt (`isInbox`: eigener Scratch-Ordner, kein Git, kein Worktree – auch beim Empfänger).
- Eine Hülle, die nie ein Sync-Objekt bekam (Dialog geöffnet, nichts geteilt), wird beim Schließen aufgelöst: Stück zurück,
  Hülle weg – auch wenn der Dialog anders verschwindet. Was trotzdem liegen bleibt (Absturz), räumt der nächste Start auf
  (`releaseStale`), aber nur Hüllen, die dieses Gerät angelegt hat und die nie abgeglichen wurden (`share_pieces.local`,
  das erste Sync-Objekt löscht die Marke). Abgeglichene und empfangene Hüllen bleiben, auch wenn das Sync-Objekt später
  fehlt (Abmelden, Verlassen) – dann als lokale Kopie.
- Einzeln geteilte Chats wandern nicht per Gerätewechsel (die Übergabe lehnt Hüllen ab); sie kommen über den Abgleich.
- „Nur dieses Stück“ aus einem Projekt geht nur, solange das Projekt nicht mit anderen geteilt ist: Das Stück zöge sonst
  aus dem Objekt aus, das die anderen Mitglieder haben. Chats aus Projekten gehen nur als ganzes Projekt oder als Kopie.

Grenzen: Ältere Apps kennen `piece` nicht und zeigen die Hülle als kleines Projekt mit einem Stück. Wer ein Stück aus
einer Hülle in ein anderes Projekt verschiebt, nimmt es aus der Freigabe heraus (die Hülle bleibt leer und unsichtbar).

## Nur Speicher (ohne Server)

Eigene Geräte gleichen über einen Ordner (iCloud Drive, Dropbox, Netzlaufwerk) oder einen S3-kompatiblen Bucket ab.
Es gibt keine Instanz, die prüft oder ordnet; alles hier muss gegen einen beliebig manipulierenden Speicher halten.

Code: `src/main/sync/storage/` – `backend.ts` (Ordner: Temp-Datei + fsync + rename), `s3.ts` (eigene SigV4, kein SDK),
`format.ts` (Dateiformat), `store.ts` (Lesen/Schreiben/Verdichten), `sync.ts` (Anbindung an die Engine), `pairing.ts`.

### Schlüssel

- Speicher-Schlüssel = `generichash("alraune-store-key-v1\n" + storeId, privater Bereichsschlüssel)`. Der private
  Bereichsschlüssel kommt aus der Identität, also aus den 24 Wörtern: dieselben Wörter öffnen denselben Speicher.
  `store.json` enthält nur `storeId` und einen Prüfwert (`storeCheckOf`), damit falsche Wörter sofort auffallen.
- Jedes Gerät hat ein eigenes Ed25519-Paar. Geräte-ID = `"d" + b64(generichash(12, signPublic, "alraune-store-device-v1"))`.
  Das Zertifikat (Gerät von der Person signiert) liegt mit dem Speicher-Schlüssel verschlüsselt in `device.json`;
  geprüft werden Signatur, dass der Signierer die eigene Identität ist, und dass die ID zum Schlüssel passt.
- Datensätze bleiben mit dem Inhalts-Schlüssel ihres Objekts versiegelt wie beim Server; das Segment ist eine zweite
  Hülle darum.

### Layout

```
alraune-store-v1/
  store.json                       storeId, Prüfwert
  devices/<geräte-id>/
    device.json                    Zertifikat (verschlüsselt)
    manifest.json                  head, Kettenwert, letzter Snapshot – signiert
    read.json                      Lesestand je anderem Gerät – signiert
    seg/000000000001.seg …         Segmente
    snap/000000000040.snap         Snapshot
    blobs/<zufalls-id>/<i>.part    angehängte Dateien (wie beim Server verschlüsselt), done.json
  pairing/<zufalls-id>/…           Kopplung, nach Abschluss oder 1 h gelöscht
```

Jedes Gerät schreibt nur in seinen Ordner. Keine Titel, Namen oder Pfade in Datei- oder Ordnernamen; der Test
„Namen und Inhalte verraten nichts“ prüft alle Namen gegen eine Liste erlaubter Muster und alle Bytes auf Klartext.

### Segment

Kopf `alraune-store-seg-v1\n<t>\n<gerät>\n<seq>\n<prev>\n<hash des Chiffrats>`, Ed25519-signiert, Inhalt
XChaCha20-Poly1305 mit AAD `alraune-store/<t>/<gerät>/<seq>`. Kettenwert = `generichash(kopf)`, `prev` des ersten
Segments ist `genesis`. Ein Snapshot (`t = snap`) hat dieselbe Hülle; sein `prev` ist der Kettenwert am Kopf, an den er
anschließt. Leser prüfen der Reihe nach Signatur des Geräts, Stelle (seq und Dateiname), `prev` gegen den eigenen
Lesestand und vor dem Anwenden des letzten Segments den Kettenwert im Manifest.

### Lesen

Ausgelöst im eingestellten Abstand (Standard 60 s), sofort bei Fokus der App (höchstens alle 5 s) und nach eigenem
Schreiben. Je Gerät:

| Fall | Verhalten |
|---|---|
| Segment fehlt, Snapshot deckt es ab | Snapshot lesen, danach weiter |
| Segment fehlt oder ist halb geschrieben, iCloud-Platzhalter (`.name.icloud`) | „noch nicht da“, später erneut; Hinweis erst nach 15 min |
| Signatur, Stelle oder Kette falsch | Gerät wird übersprungen, Warnung |
| Manifest-Kopf kleiner als der eigene Lesestand | Rücksetzung erkannt, nichts angewendet, Warnung |
| Gleicher Kopf, anderer Kettenwert | Gabelung erkannt, Warnung |
| Konfliktkopien (`… (1).seg`, `conflicted copy`) | ignoriert; im eigenen Ordner gelöscht |
| Eintrag gehört zu einem Projekt/Thread, das erst ein anderes Gerät mitbringt (neues Gerät liest B vor A) | geparkt (lokal, weiter versiegelt, höchstens 2000), nach dem Lesen aller Geräte und in späteren Durchgängen erneut angewendet |

Zusammengeführt wird mit derselben Maschinerie wie beim Server: Datensätze nach `at` + Hash (Zukunft wird auf
„jetzt“ gekappt), Docs/Designs/Whiteboards über Yjs.

### Verdichten

Nach 100 eigenen Segmenten schreibt ein Gerät einen Snapshot seines ganzen Stands. Eigene Segmente werden erst gelöscht,
wenn der Snapshot sie abdeckt **und** jedes andere bekannte Gerät sie laut seiner `read.json` gelesen hat. Ein Gerät,
das monatelang offline war, liest danach den Snapshot und den Rest.

### Ehrliche Grenzen ohne Server

- **Rücksetzung** fällt nur einem Leser auf, der den neueren Stand schon gesehen hat. Ein neues Gerät, dem ein alter
  (gültig signierter) Stand vorgelegt wird, merkt es nicht.
- **Gelöschte Segmente** sehen aus wie „noch nicht angekommen“. Wer Schreibzugriff auf den Ordner hat, kann Abgleich
  verhindern, aber nichts unterschieben.
- **Zwillingskette**: Schreibt jemand mit dem Geräteschlüssel zwei Ketten, können Zwischenstände der zweiten angewendet
  werden, bevor der Kettenwert im Manifest die Abweichung zeigt. Ohne den Geräteschlüssel geht das nicht.
- **Kein Widerruf**: „Entfernen“ löscht den Ordner eines Geräts. Ein verlorenes Gerät mit Schlüssel kann sich neu
  eintragen. Abhilfe nur über neue Wörter und einen neuen Speicher.
- **Angehängte Dateien** werden im Speicher nie aufgeräumt. Ihre IDs sind zufällig; die Integrität kommt aus der
  sha256 im versiegelten Verweis, nicht aus dem Speicher.
- **Reihenfolge** über `at` hängt an den Uhren der Geräte (wie beim Server, aber ohne Server-Zeit als Gegenprobe); je
  Datensatz steigt `at` immer an (siehe oben), falsch gehende Uhren entscheiden nur echte Gleichzeitigkeit.
- **Harter Abbruch** zwischen Segment/Manifest und dem eigenen Stand: Das Gerät merkt sich den neuen Stand vor dem
  Manifest (`appending`) und übernimmt beim nächsten Abgleich das eigene Manifest, statt sich als neues Gerät
  einzutragen. Schreiben in den Ordner ist atomar; scheitert es (Platte voll), bleibt keine Temp-Datei liegen.
- **Sichtbar** bleiben: Anzahl der Geräte, Anzahl und Größe der Segmente und Dateien, Zeitpunkte der Dateien.
- **Alten Speicher leeren** nach einem Umzug bietet die App nur für einen Speicher an, in dem dieses Gerät eingetragen
  war. Wer einen Ordner nur gewählt hat (Schlüssel fehlt noch), kann ihn darüber nicht löschen. Schreibrechte auf den
  Ordner selbst erlauben das natürlich trotzdem – das ist eine Bediengrenze, kein Schutz.
- **Umzug heißt neuer Schlüssel**: Am neuen Ort entstehen neue 24 Wörter; die alten öffnen nur den alten Speicher.

### Kopplung ohne Server

Dasselbe Protokoll wie beim Server (Angebot, Challenge, Code-Vergleich, versiegelte Antwort); statt eines Postfachs am
Server dienen `pairing/<id>/{challenge,reveal,answer}.json`. Im Angebot steht `store:<storeId>` statt einer
Server-Adresse. Der sechsstellige Code bindet beide Seiten; wer nur den Ordner hat, kann die Antwort nicht öffnen.

### Zugangsdaten

Das S3-Geheimnis und der Geräteschlüssel liegen im Tresor (`safeStorage`, Schlüssel `store`). In Testinstanzen
(`LEITSTAND_TEST=1`) gilt der Datei-Ersatz im Test-Datenordner; der Schlüsselbund wird dort nie angefasst.

## Live-Artefakte (Stufe 1)

- Die Seite sieht nie Zugangsdaten: Aufrufe gehen über den Vermittler im Hauptprozess, der die gespeicherten Kopfzeilen,
  Umgebungswerte und OAuth-Token wie der Connector-Proxy einsetzt. Fehlermeldungen laufen durch `redact`.
- Antwort-Speicher `<dataDir>/runtime/cache/<artefakt>.json`: jeder Eintrag mit demselben `SecretCipher` verschlüsselt wie
  die Connector-Geheimnisse (`secretCipher()` in `hub/connectors.ts`, in der App `safeStorage`). Schlüssel des Eintrags ist
  ein SHA-256 über Server, Werkzeug und Eingabe – Eingaben liegen nicht im Klartext. Nicht lesbar (anderes Gerät,
  anderer Schlüssel) = nicht vorhanden. Älter als 24 h oder über 2 MB: verworfen.
- Zustimmung (`consent.json`) und Protokoll (`log/*.jsonl`) sind nicht verschlüsselt, enthalten aber keine Inhalte:
  Artefakt-ID, Prüfsumme, erlaubte Werkzeugnamen; Werkzeug, Zeit, Status, Dauer, Größe. Dateien mit Modus 0600.
- Nichts davon wird abgeglichen oder geteilt: Zustimmung gilt je Gerät und Nutzer; im Team stimmt jeder selbst zu und
  nutzt seine eigenen Connectors.
- Grenze: Die verschlüsselte Ablage schützt vor dem Lesen der Datei, nicht vor einem Angreifer mit Zugriff auf die
  laufende App bzw. den Schlüsselbund.

## Live-Artefakte (Stufe 2): Speicher der Seite

- Einträge (`artifact_store`) gehen wie Docs und Designs als Yjs-Dokumente `store:<artefakt>` und
  `storeadmin:<artefakt>` in das verschlüsselte Projekt-Log; der Server sieht nur die Marke `artifactTag(objekt, doc)`
  (BLAKE2b über Objekt und Dokumentschlüssel), nie Pfade, Inhalte oder Besitzer. Zwei Dokumente statt einem, damit eine
  spätere Prüfung auf dem Server (Stufe 3) „nur Admins schreiben“ an der Marke festmachen kann.
- `owner` im Eintrag ist die Konto-ID aus dem Abgleich bzw. `local` – nicht signiert. Eine Person mit Schreibrecht kann
  deshalb mit einer veränderten App fremde Einträge überschreiben; die Regel `owner` schützt vor Seiten und
  versehentlichen Änderungen, nicht vor bösen Teammitgliedern. Seit Stufe 3 (unten) sind Einträge signiert.
- Lokal liegt der Speicher unverschlüsselt in der Datenbank wie die übrigen Projektdaten.

## Live-Artefakte (Stufe 3): signierter Speicher

- Jeder Eintrag in geteilten Bereichen trägt `sig`: Ed25519 mit dem Identitätsschlüssel von `by` über
  `"alraune-store-v1\n" + Projekt + "\n" + Artefakt + "\n" + Bereich + "\n" + Pfad + "\n" + owner + "\n" + by + "\n" + at
  + "\n" + (deleted ? 1 : 0) + "\n"` und BLAKE2b-256 des kanonischen JSON von `data` (`sync/store-sig.ts`). Der Bereich
  (`store`/`storeadmin`) steht darin, damit eine Signatur nicht zwischen den Dokumenten wandert; Pfad und Artefakt, damit
  sie nicht auf einen anderen Eintrag passt.
- Empfänger prüfen gegen den Schlüssel aus der Mitgliederliste (bestätigt → bekannt → Liste, wie bei Kommentaren) und
  die Rolle im Bereich; sie nehmen nur ein neueres `at` an (kein Wiedereinspielen alter, gültig signierter Fassungen).
  Ein fremd überschriebener oder gelöschter `owner`-Eintrag wird verworfen, ebenso Admin-Einträge von Nicht-Admins.
- Löschen ist ein signierter Grabstein. Fehlen im Yjs-Stand löscht nichts – sonst könnte jedes Mitglied fremde Einträge
  durch Weglassen entfernen.
- Admin-Speicher läuft unter eigenem Präfix `yjs-s`; der Server nimmt es nur von owner/admin an (Anhängen und
  Verdichten). Das ist die einzige Prüfung, die er selbst leisten kann – owner-Einträge und Signaturen prüfen die Empfänger.
- Grenze: Die Prüfung macht die App. Der Server sieht weiter nur Marken; ein Stufe-2-Gerät übernimmt, ohne zu prüfen.
  Unsignierte Einträge werden nur als neue angenommen, nie zum Überschreiben.
- Private Daten (`users/<ich>/…`) verlassen das Gerät nicht.


## Live-Artefakte (Stufe 4): Raum

- Raum-Nachrichten zwischen Geräten sind mit dem Inhalts-Schlüssel des Projekt-Objekts verschlossen
  (`sealJson`, aad `alraune-room-v1\n<objekt>\n<marke>`, `kv` = Schlüsselversion). Der Server sieht Objekt-ID, eine
  Marke (`artifactTag(objekt, 'room:<artifact>/<raum>')`, ohne Schlüssel nicht umkehrbar, aber für denselben Raum gleich)
  sowie Größe, Zeitpunkt und Konto der Nachricht. Er speichert nichts.
- Wer welches Ereignis senden darf (Lesende nur presence, Admin-Themen), prüft jede App beim Empfang gegen die Rolle des
  Absenders in der Mitgliederliste; den Absender (Konto) setzt der Server. Ein Mitglied mit veränderter App kann also
  Ereignisse senden, die andere Apps verwerfen – sie kommen bei ehrlichen Apps nicht an. Mitglieder lesen alle
  Nachrichten ihres Raums; Gäste und Fremde kommen nicht hinein.
- Nachrichten sind nicht signiert: Innerhalb eines Kontos kann jede Verbindung als jede Instanz dieses Kontos auftreten,
  und ein unehrlicher Server kann das Absender-Konto frei setzen – also Ereignisse eines Admins vortäuschen (Admin-Themen
  sind gegen den Server nicht geschützt). Lesen kann er die Inhalte nicht. Wer aus dem Bereich entfernt wird, hört
  höchstens noch bis zur nächsten Prüfung (≤ 3 Minuten) mit; neue Schlüssel nach dem Entfernen schließen ihn ohnehin aus.

## Live-Artefakte (Stufe 5): Geheimnisse für Live-Seiten

- Werte liegen in der Einstellung `runtime.secrets`, verschlüsselt mit `secretCipher()` (safeStorage, wie
  Connector-Geheimnisse); nie abgeglichen, nie an die Oberfläche (nur Namen, Hosts, Datum). Beobachtete Aufrufe für das
  Auffrischen (`runtime/watch/`) und Antworten (`runtime/cache/`) sind ebenso verschlüsselt.
- Die Seite sieht nie einen Wert: Platzhalter werden erst im Hauptprozess eingesetzt, nur für Hosts, die der Tresor
  freigibt, und nie in der Adresse. Bestätigungen zeigen den Platzhalter. Antworten werden geschwärzt (Klartext,
  URL-/Base64-Form, JSON-Maskierung, ganze eingesetzte Header). Nicht erkannt werden umgerechnete oder neu kodierte
  Echos – ein freigegebener Dienst kann den Wert also in veränderter Form zurückgeben.
- Das iPhone bekommt nur, was die Seite auch am Mac bekäme (geschwärzte Antworten); ausgeführt wird auf dem Mac.

## Tests

- `tests/store-format.test.ts`: Segmentformat und Manipulation (Signatur, Stelle, Kette, Zwilling, Rücksetzung, fremdes
  Manifest), halbe Dateien, Platzhalter, Konfliktkopien, Verdichten mit Lesestand, fremde Person liest nichts, SigV4
  gleich der Server-Fassung
- `tests/storage-e2e.test.ts`: drei Engines über einen gemeinsamen Ordner und – mit `ALRAUNE_TEST_S3` – über MinIO:
  Kopplung, 24 Wörter, gleichzeitige Änderungen, Yjs, Anhang, lange offline + Verdichten, neues Gerät über Snapshot,
  abgebrochenes Schreiben, Konfliktkopie, Platzhalter, Namen ohne Inhalt, Umzug Speicher → lokal → neuer Ordner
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
- `tests/design-assets.test.ts`: Pfadregeln gegen bösartige Verweise (`..`, absolut, Links, HTML, Dubletten …),
  Erfassen im Versionsordner, Yjs-Abbildung, Ablage beim Empfänger, Platzhalter, ein Blob je Inhalt
- `tests/design-assets-e2e.test.ts`: Bild im Design bei Alice → bei Bob an derselben Stelle (echter Server), im
  Speicher nur Chiffrat, gleicher Inhalt einmal, Bob lädt nichts erneut hoch, Löschen geht mit
- `tests/author-sig.test.ts`: Autorensignatur (Rundlauf, Manipulation, fremder Schlüssel, Neu-Signieren, Empfang) und
  Anzeige-Logik der Autorenzeile
- `tests/share-unit.test.ts`: Freigaben (fremd, manipuliert, falsche Version/Konto, erster Kontakt), Wechsel, Links
- `server/test/rights.test.ts`: Rechte je Artefakt (SQLite/Postgres) – Sperre für Konto und `*`, Stapel ganz abgelehnt,
  Umgehung ohne Marke, Verdichten (Momentaufnahme und Löschen), Verwaltung nur owner/admin, Entfernen räumt ab
- `tests/artifact-rights-e2e.test.ts`: zwei Personen gegen einen echten Server – „Nur lesen“ an einem Doc: nichts gesendet,
  Server 403 (mit und ohne Marke), Fälschung unter fremder Marke verworfen, Design daneben frei, Aufheben, `*`
- `tests/comments-e2e.test.ts`: zwei Personen gegen einen echten Server – Kommentar und Pin mit Autor, Antwort und
  Erledigt von Bob mit „Nur kommentieren“ (Bearbeiten kommt nicht an), Yjs unter Kommentar-Kennung, fremder Autor,
  fremde Marke, fremdes Bearbeiten und Löschen verworfen, Bearbeiten/Löschen durch Autor und Besitzerin, „Nur lesen“ → 403
- `tests/comment-guard.test.ts`: Hauptprozess – Kommentieren bei „Nur kommentieren“, nicht bei „Nur lesen“; fremde
  Kommentare nicht ändern, löschen nur owner/admin, Löschvermerk
- `tests/share-e2e.test.ts`: zwei Personen gegen einen echten Server – Code-Bindung, Teilen, Nachladen der Geschichte,
  Autoren, Link, Leserolle, Entfernen mit Wechsel, Organisation mit Code-Pflicht
- `tests/link-content.test.ts`: Momentaufnahme mit Doc/Design/Projekt, Bildgrenzen, Pfad-Ausbruch und Verknüpfungen,
  Größenlimit, Formprüfung, Übernehmen (fremd)
- `tests/link-docs-e2e.test.ts`: Link mit Doc und Design gegen den echten Server; mit `ALRAUNE_PLAYWRIGHT=<pfad zu
  playwright-core>` zusätzlich in Chromium: Inhalte sichtbar, kein Board-Skript läuft (inline, Event-Handler, Skript aus
  demselben Origin), Gegenprobe ohne `sandbox` führt das Skript aus
- `tests/link-scripts-e2e.test.ts`: Rechner-Seite mit eigener Skriptdatei gegen den echten Server; mit
  `ALRAUNE_PLAYWRIGHT` in Chromium: rechnet (23 × 3 = 69), liest weder Elternfenster noch dessen Adresse/Fragment,
  `origin` `null`, kein Cookie/Speicher, fetch/Bild/Formular/Navigation oben/Pop-up blockiert, kein Treffer am Server
- `server/test/web-board-frame.test.ts`: leere sandbox-Liste vor `srcdoc`, `allow-scripts` nur im Skript-Rahmen, keine
  anderen `allow-*` im Code, Inhalt nur an den eigenen Rahmen, CSP-Direktiven beider Seiten
