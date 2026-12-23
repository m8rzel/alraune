# Encryption for sharing and sync

Status: phase 1 (keys and sync for one person). **Not yet externally audited.** All algorithms come from
libsodium (via `libsodium-wrappers-sumo`) and `@scure/bip39`. Nothing here is invented, only
combined. The code lives in `packages/protocol` (Apache 2.0) and `src/main/sync`.

## Principle

- **The default is "Local only".** Then there is no network traffic, no key and no dialog at startup.
- Sharing and sync are deliberate decisions, made per project (later also per chat, thread or artifact).
- The server, whether self-hosted or the hosted cloud, only ever sees sealed data. Titles are encrypted too.
  Searching only happens on the device.

## Keys

| Key | Kind | Where it is stored |
|---|---|---|
| Recovery key | 256 bits of randomness, shown as 24 English BIP39 words | Only on paper or in the printed kit. The app shows it once and forgets it after confirmation (`SyncEngine.confirmKey` overwrites the bytes). |
| Personal key | X25519 (sealing) + Ed25519 (signing) | Derived from the recovery key. On every set-up device it is stored in the settings sealed via `safeStorage` (key in the macOS keychain), never in plaintext in SQLite. |
| Device key | Ed25519 per device | Signed by the personal key (device certificate); the server verifies the signature. |
| Space key (private) | 256 bits, derived from the personal key (see below) | Not stored anywhere. The server only has it sealed; the app never takes what it delivers but computes it itself. |
| Space key (shared, from phase 2) | 256 bits per space | On the server, sealed per member. `crypto_box_seal` does not authenticate the sender – from phase 2 on every sealed key therefore carries a signature by its issuer. |
| Content key | 256 bits per object (project …) | Stored on the server and locally, sealed with the space key. |

### Derivation (fixed, never change)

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

(In the block above: entropy = BIP39 words → bytes, checksum verified; Personen-Kennung = person identifier;
privater Raum-Schlüssel = private space key; privater Bereich (Kennung) = private space identifier; Schlüssel = key,
geheim = secret, öffentlich = public. The derivation constants are what count and must never change.)

Because the private space key is derived, a server can neither slip in a key of its own nor
present a second "private" space. In phase 1 the app does not accept objects from other spaces at all.

Test vector: entropy `00 01 … 1f`. The words, public keys and the identifier are in
`tests/protocol.test.ts`. If this test fails, existing users can no longer
recover their keys.

## Envelopes

Content is sealed with XChaCha20-Poly1305 (IETF) and carries a random 24-byte nonce. The format is
`a1.` + base64url(nonce ‖ ciphertext). The additional data (AAD) binds each envelope to its place:

- Content key: `<objekt-id>/key`
- Metadata (title): `<objekt-id>/meta`
- Entry in the change log: `<objekt-id>/<eintrag-id>`

(`objekt-id` = object ID, `eintrag-id` = entry ID.) An envelope therefore cannot be moved unnoticed into another object or to another entry.
If the server changes bytes, this is noticed when opening. The entry is then skipped and not applied.

Entry identifiers are BLAKE2b-128 over the record's `art:id:prüfsumme` (kind:id:checksum), keyed-hashed with the
content key. The same version yields the same identifier (the server only accepts it once); but the server cannot
confirm a guess about a piece of content from the identifier.

## Sync model

The server keeps a change log per object. It assigns sequential numbers, sorts and stores, nothing more.
Devices fetch everything since their own position via `/v1/feed?after=`. Live notifications via WebSocket are only a
nudge; in addition there is a sync every minute.

The app resolves conflicts:

- Every version whose checksum the server does not have yet is uploaded (table `sync_pushed`, checksums only).
  This way renames without a new timestamp and fully streamed answers also arrive. Answers still in progress
  wait until they are finished. Fetched versions count as known and are not sent back.
- Projects and threads: every version carries the time of its upload; the last uploaded one wins everywhere,
  ties are decided by the checksum. The timestamp is always after that of the version of the same record known here
  (+1 ms, `clock.ts`), so that a device clock running behind does not lose its own change;
  incoming timestamps are accepted up to 400 days ahead (so a clock running ahead does not break the others' sync). Fetching happens before sending, so a change from the other device is not
  overtaken by an older own version. Exactly the incoming version is taken over (otherwise the devices would endlessly send
  each other differing checksums). If two devices change the same record between two syncs,
  the version uploaded later wins as a whole.
- A thread's status (running, waiting …) stays per device; a new thread arrives paused.
- Messages: text and shared metadata are taken over; local fields (reactions, read state) stay.
- Docs and designs (including whiteboards): simultaneous editing with the CRDT Yjs, see the next section.

## Simultaneous editing (docs, designs, whiteboards)

Code: `src/main/sync/collab*.ts`. For each doc or design every device keeps a Yjs document (Yjs 13.6, MIT, bundled):

| Part | Type | Content | Merging |
|---|---|---|---|
| `meta` | Y.Map | `kind` (`doc`/`design`/`page`), `title`, `mode`, `format` (page: `markdown`/`html`/`pdf`) | one version wins per field |
| `text` | Y.Text | the doc's Markdown; a page's text (Markdown, HTML) | character by character |
| `boards` | Y.Map | board ID → JSON of the properties | one version wins per board |
| `html` | Y.Map → Y.Text | HTML per board | character by character |
| `notes` | Y.Map | element ID → JSON (note, shape, connector …) | one version wins per element |
| `order` | Y.Map → Y.Array | order of boards and elements | moving different elements is preserved |

**Format in the log.** Yjs changes are stored as separate entries in the change log *of the project* – same content key,
same space, same key rotations and moves as the other records. The record (sealed like
any other, AAD `<objekt-id>/<eintrag-id>`):

```
{ t: 'crdt', v: { project_id, doc: 'doc:<id>' | 'design:<id>', u: base64url(Yjs-Update), snap?: true, by?: <E-Mail> } }
```

Entry identifier: `yjs-a` + artifact mark + base64url(BLAKE2b-128(`<doc>\n` ‖ update, key = content key)).
From the prefix the server recognizes compactable entries – and thus that it is a change to a doc/design.
The mark (section "Permissions per artifact") shows it which entries belong to the same doc/design, not to which one.
Older versions without a mark (`yjs-` + hash) remain valid.

**Flow.** Before fetching, the device takes its own changes into the Yjs document (the difference from the last applied
state; text as the smallest contiguous change). Incoming updates are applied, and the merged state
is written as a **new version** (history stays). Then own updates go out. If the doc editor saves on
a state that has since been superseded (`baseVersion`), the app does a three-way merge of both versions instead of
overwriting. The same goes for the design editor and whiteboard (`changeDesign` → `mergeDesign`): the own change is applied to the state
of back then and merged with the current one via the same Yjs mapping. If both change the same board or
element, the own (later saved) version applies as a whole; against a deletion, the change always wins. The
UI then says which element is affected and which version applies. After an already
merged save, the board editor sends the sent text as `baseHtml` until it has reloaded (nothing duplicated, nothing reverted). If two devices create the same content independently (e.g. after a handoff), they use the same
Yjs identifier for it (from doc ID and content) – nothing is created twice.

**Compaction.** When a doc has ≥ 200 entries, a device with write access appends a snapshot
(`Y.encodeStateAsUpdate`, `snap: true`) via `POST /v1/objects/:id/compact` and has exactly those entries deleted that
it has applied itself (at most 5000, only identifiers with `yjs-`). Anyone who had not fetched them yet gets their
content via the snapshot. Limit: the server cannot check whether the snapshot really contains the deleted entries
– a malicious member with write access can thus replace the doc history on the server with an empty state.
The other devices' local versions remain. The server can never delete ordinary records this way (route and storage check the
prefix). The quota applies as for appending.

**Simple pages** (`kind: 'page'`, code `collab-local.ts` `pageSource`/`writePage`): Markdown artifacts, single
HTML pages (without a design folder) and PDFs from their own version folder are synced under the same identifier as a design
(`design:<artifact-id>`) – same mark, same permissions, indistinguishable for the server. Markdown and HTML
as `text` (at most 2 MB, otherwise the page stays on the device), PDFs as exactly one entry in `assets` (reference as
for design files: blob, key, size, SHA-256; file encrypted in chunks via the blob path). When writing:
a page never replaces an artifact of a different kind or format with the same ID (not a design either); a
PDF content with more than one file, a path with a folder or an extension other than `.pdf` is discarded. An
HTML page may be converted into a design elsewhere (then the design content applies). Side files of an HTML page
are not synced.

**Checks when writing.** An entry only applies to its object's project; a doc/design with the same ID in
another local project stays untouched. Board and element IDs must match the fixed pattern (they become
file names), boards at most 60 and 2 MB each.

**Limits.**

- Simultaneous change of the same board (name, size, position) or the same element: one version wins as a whole.
  Texts (doc, board HTML) are merged character by character – the HTML can become invalid at the seams.
- If two people create a board with the same ID at the same time (same name), one HTML wins.
- "Live" means: at the next sync (about 1.5 s after saving, nudged via WebSocket, otherwise every minute) – no
  keystroke-by-keystroke sync. The design editor and whiteboard take over incoming versions immediately, without
  losing selection, zoom and scroll – just not in the middle of dragging or typing (then afterwards; the own change is
  merged). An open board in the board editor reloads after merging (the selection in the board is lost).
- Merging on save applies per save: whoever drags the same element at the same time "wins" with the later
  save; when syncing two simultaneous updates, Yjs decides (higher identifier) – the same on all devices.
- `by` (who is currently editing) is not signed, display only.
- Images and other files next to the boards are not synced. A single update over about 2.9 MB (a huge
  board HTML) is not uploaded; a snapshot over this limit does not compact (the log keeps growing).
- The Yjs state is stored unencrypted in the database on the device – like the docs themselves.

What is synced: project (name, color, instructions), threads (title, state, harness, model) and messages of the kinds
text, status, error and tool (only the tool name). From the metadata only `harness`, `model` and `name` are synced.
Plus the project's docs and designs/whiteboards as Yjs state (title, content, boards, elements; without image files).

What is never synced:

- local paths, working folders and worktrees
- harness sessions and logins
- locks
- result files, files from project folders and tool inputs (they contain paths and commands)
- keys

A project that comes from another device gets an empty folder here under `<data folder>/geteilt/<id>`.

Attached files are synced separately as encrypted blobs (section "Attached files"), as are images and
other files of designs (section "Design files").

## Permissions per artifact (docs, designs, whiteboards)

Code: `server/src/rights.ts`, `src/main/sync/engine.ts` (section "Rechte je Artefakt"), `src/main/sync/artifact-guard.ts`,
UI `src/renderer/src/components/share/ArtifactRights.tsx`. Contract: `packages/protocol/src/wire-share.ts`.

What can honestly be enforced – and what cannot:

| Wish | How | Who enforces it |
|---|---|---|
| A member may only read or comment on a doc/design | restriction per artifact mark and account (or `*`) | **Server** (rejects writes) + recipients check the mark |
| A member should not see a doc at all | **not possible** within the same project | – (all members have the project's content key) |
| A guest sees only one specific artifact | share a read link of this artifact or a separate project containing only this artifact | Cryptography (separate key) |

- **Artifact mark** = base64url(BLAKE2b-128(`alraune-artifact-v1\n` + object ID + `\n` + `doc:<id>`/`design:<id>`)), without
  a key, so that it survives key rotations. The IDs are random (`newId`, 12 characters from 62, ~71 bits), so the server
  cannot trace the mark back to a known doc. It is part of the entry identifier, which is in the AAD
  (`<objekt-id>/<eintrag-id>`): the server cannot swap it unnoticed.
- **Server**: `object_rights (object_id, tag, account_id, role)`; owner/admin set them, are never restricted themselves,
  only downward restrictions (`viewer`, `commenter`). When appending and compacting: identifier with a blocked mark →
  403; Yjs identifier **without** a mark from an account that is restricted anywhere in the project → 403 (otherwise the
  block could be bypassed with the old format). Compaction checks the snapshot **and** every identifier to be deleted.
- **Recipients** (`applyEntry`): a mark must match the doc in the decrypted content, otherwise the entry is discarded –
  so a restricted member cannot write into a blocked artifact under the mark of an unrestricted one (the
  server does not see the content). Entries without a mark remain valid (older history, older apps).
- **Own device**: the engine fetches the permissions on every sync (`GET /v1/objects/:id/rights`), does not take local
  changes to blocked docs into the Yjs document, sends nothing of them and does not compact them. The doc editor, design editor
  and whiteboard show "Read only"/"Comment only" and are write-protected; the main process also blocks saving
  (`saveDoc`, `changeDesign`, upload/restore version, rename – so also agents via MCP).

Limits:

- Only editing is restricted. Anyone who has the project can read every doc in it.
- "Comment only" lets comments through (own identifier, section "Comments on docs and designs"), "Read only"
  blocks them too.
- The server learns which entries belong to the same artifact (number and timing of changes per artifact).
- Enforcement on the server: an operator colluding with a restricted member can bypass the block
  (entries without a mark are accepted by recipients). Against a member acting alone the block helps.
- Check and write are not in one transaction: an entry arriving at the same time the restriction is set
  may still get through.
- Effective on a device after its next sync; local changes made until then stay in the outbox (go
  out as soon as the restriction is lifted) or are covered by the next incoming state as a new version
  (history stays).

## Comments on docs and designs

Code: `src/main/sync/comments.ts` (records, signature, check/apply), `src/main/sync/engine.ts` (section
"Kommentare", `applyEntry`), server `server/src/rights.ts` (`checkSpaceWrite`, `checkArtifactWrite`), contract
`packages/protocol/src/wire-share.ts` (`COMMENT_ENTRY_PREFIX`).

Comments (doc comments on a quote, design pins on a board, whiteboard pins on the canvas, pins on simple pages,
replies) go into the log as **ordinary records** – not
via Yjs: Yjs entries are opaque to the server, it could not distinguish "comment only" from "edit" there,
and author, signature and "last one wins" already exist for records (as with messages).

- **Three kinds** per comment, each with its own identifier (`<art>:<kommentar-id>`, i.e. `<kind>:<comment-id>`; the last uploaded version wins):
  `comment` (text, version, quote or pin, reply-to, kind `user`/`harness`, author account and email),
  `comment-state` (resolved/open, note, who set it), `comment-del` (deletion marker, who deleted it).
  Collected comments not yet sent (drafts) are not synced; delivery to threads/chat stays per device.
- **Entry identifier** = `cmt-a` + artifact mark (22) + base64url(BLAKE2b-128(record key, content key)).
  From it the server only sees: a comment on artifact X (mark), not the text, author or location.
- **Server**: owner/admin/editor may append; **commenter/guest of the space only `cmt-` entries** (otherwise 403);
  viewer nothing. A `viewer` restriction on the mark (for the account or `*`) also blocks comments (403),
  `commenter` only blocks Yjs. Compaction never deletes comments (no `yjs-` prefix).
- **Signature** (shared spaces): Ed25519 with the identity key over
  `alraune-comment-v1
<art>
<signierer>
` + BLAKE2b-256(canonical JSON without `sig`); signer (`signierer`) = author (`comment`)
  or whoever set the status/deletion marker. Stamping happens before sending: comments without an author originated here
  (or came from own devices in the private space) and get the own account; locally changed own comments are re-signed,
  others' never.
- **Recipients** (`applyEntry` → `applyComment`), each point discards the entry:
  - `cmt-` identifier ⇔ comment record: nothing else is valid under the identifier (otherwise a commenter would write
    messages or Yjs), and comment records are only valid under it;
  - mark ≠ mark of the doc/design in the content (otherwise a comment on a "Read only" artifact under a foreign mark);
  - shape (lengths, IDs, doc key), project;
  - signer unknown (key: confirmed by code → known on the device → member list with a matching
    identity identifier) or signature wrong;
  - `comment` at a known ID with a different author (nobody takes over or changes others' comments), on a different
    doc, or a reply to a comment on a different doc;
  - `comment-del` from someone who is neither the author nor owner/admin of the space (role according to the member list).
  Whiteboard pins are stored under the board identifier `_wb` (x/y on the canvas, element ID as anchor), page pins under
  `_page` – both on the key `design:<artifact-id>`, checks as above.
  Pins that move with their element carry the offset in the already signed field `anchor`: `<element-id>@<rx>,<ry>`
  (ten-thousandths of the element's width/height at placement, computed in the main process from the real position, not taken
  from the caller; `src/shared/whiteboard.ts`). Canonical form, signature prefix `alraune-comment-v1` and shape check
  stay unchanged – there is no new field and no new version; older devices store the anchor as text and
  show the pin at x/y (position at placement). The displayed position is derived from element + offset; moving or
  resizing an element therefore creates no new comment record. Via the anchor, a member can only influence the
  display of their own (signed) pin.
  If the doc/design/page is still missing (it arrives via Yjs later in the same sync), the entry waits (`sync.pendingComments`,
  at most 2000) and is applied again after the next apply step.
- **Own device**: the main process blocks commenting, replying and resolving for "Read only" (`assertCanComment`);
  editing only your own, deleting your own or as owner/admin (`commentAuthority`). Comments on "Read only" artifacts do
  not go out (otherwise the whole batch would get 403). commenter/guest/viewer in the space count as
  "Comment only" or "Read only" for every doc/design (notice in the editor, saving blocked).
- **Storage only**: the same records and identifiers; without author and signature (own devices only).

Limits:

- The server sees on which artifact (mark) comments are made, how often and when, not the text, location or author.
- The delete right of owner/admin relies on the roles in the member list from the server – an operator can thus enable a
  member to delete others' comments (not to write under someone else's name).
- Any member allowed to comment may resolve/reopen; the status shows who last set it.
- Comments by a member whose key the device does not (yet) know – member list unreachable, member
  removed in the meantime – are not discarded but parked separately (at most 300, so that invented identifiers cannot
  displace real waiting ones) and rechecked on every sync; if the key stays unknown, they stay
  invisible. A wrong signature, on the other hand, is discarded.
- Guests only get the owners in the member list from the server; the app fetches the signing keys and roles of all members
  separately via `GET /v1/spaces/:space/signers` – without email addresses and without encryption keys
  (only identifier and signing key), only for members. The guest thus learns that there are other
  members and which role they have, not who they are (addresses only if a comment brings them along).
- Version numbers on a comment are those of the writing device (each device counts versions itself).
- Single HTML pages, Markdown and PDF artifacts (not designs) are not synced – and neither are their pins.
  Whiteboards have no comment tool; comments on them (e.g. via agents) are synced as with designs.

## New device

1. **Pairing** (commit, then reveal – like Bluetooth "Numeric Comparison"):
   1. The new device (already signed in to the same account) generates a one-time key (X25519) and a
      random number N. The QR code or pairing text contains the public key and only a commitment
      `commit = BLAKE2b(pairingId, pub, N)`.
   2. The set-up device reads the text and sends its own random number O via the server.
   3. Only then does the new device reveal N; the set-up device checks it against the commitment.
   4. Both show the code `BLAKE2b(server, pairingId, pub, commit, N, O) mod 10⁶`. The human confirms it on
      **both** devices: on the new one ("Code matches" – before that it accepts no answer, otherwise a server could
      slip in one of its own) and on the set-up one ("approve"). Then the set-up device seals the personal key together with a new
      sign-in to the one-time key (`crypto_box_seal`).

   Anyone who swaps the pairing text in transit has to commit to their commitment before they know O – they cannot
   precompute a matching code (chance of success 1 : 1,000,000 per attempt). All pairing calls are
   authenticated and only allowed for the same account; the server keeps everything for at most 10 minutes, the answer can be
   fetched once and is then deleted.
2. **Recovery words:** the device derives the key and compares the identifier with the account.
   It is only stored if they match.

**Without the words and without a set-up device, the private data on the server is lost.** The
app says so during setup and in the kit. The data on the devices themselves is unaffected.

## Attached files

What is synced: only files explicitly attached to one of your **own messages** (user role) and stored as a copy in the
app's attachment folder (`<data folder>/attachments/…`, which is where "Attach" puts them), at most 20 per message
(no fixed size limit, see below), and only in projects that are synced or shared. Never: project folders, result files, files
outside the attachment folder (not via symbolic links either: the real path is what counts), attachments of agent
or coordinator messages. Older messages that still refer to the original instead of a copy stay local.

Flow (`src/main/sync/files.ts`):

1. Before sending a project: per file a fresh key (32 bytes), SHA-256 of the plaintext, a random
   blob identifier (16 bytes). The file is split into 4 MB chunks; each chunk is sealed individually with XChaCha20-Poly1305 and a
   random nonce (`nonce ‖ ciphertext`, 40 bytes more than the plaintext). Additional data:
   `alraune-blob:1:<blob>:<nummer>:<teilzahl>` (blob, chunk number, chunk count) – a chunk only fits exactly this position of exactly this file;
   reordering, omitting and truncating are detected.
2. Upload: `POST /v1/objects/:id/blobs` (identifier, ciphertext size, chunk count), then chunk by chunk
   `PUT /v1/blobs/:id/parts/:n`, finally `…/complete`. Only then does the message carry the reference in `meta.files`
   (identifier, key, name, size, checksum, chunk size) and go to the server with it – sealed with the project's content key
   like every message. So the file's key is never exposed to the server.
3. Fetch: a receiving device checks the reference (fixed shape, limits), compares size and chunk count with the
   server's statement, decrypts chunk by chunk into a `.teil` file, checks the SHA-256 at the end and stores the file
   under `<data folder>/attachments/<project>/sync/<blob>/<name>` (name without path components). This is only recorded
   locally (`meta.files_local`, not synced, does not change the message's checksum); the UI then shows
   these copies as tiles.
4. Resumption: when created again, the server reports which chunks it already has; downloading continues after the
   last recorded chunk. Network errors leave the transfer open (next sync); cancelling (`sync.cancelTransfer`)
   also discards an upload on the server; "Retry" (`sync.retryTransfer`) restarts both. A
   modified or wrongly sealed file is discarded (state "failed"), nothing half-done is left behind.

Per file the server sees: project (object), uploading account, ciphertext size (≈ file size), chunk count,
timestamps. Not: name, content, key, checksum, which message it belongs to.

Limits:

- The reference is in the message's metadata, but the author signature only covers the text. A member with
  write access can slip a file of their own into someone else's message (just as they can change other metadata today).
  The file is only stored and displayed, never executed; opening goes through the
  extension allowlist like any attachment.
- Anyone who was once a member knows the keys of the files shared until then. After removal the
  server refuses the download; a key rotation of the space does not re-encrypt old files.
- Each file's key is stored on the devices in the local database (as is the file itself in plaintext next to it).
- A cancelled attachment is not synced; the message then only carries the remaining files.
- Size: no fixed app limit. Sending and fetching read or write chunk by chunk (one read buffer, one
  ciphertext per chunk), checksums are computed as a stream; the whole file is never in memory. Technical limit: 10,000 chunks per file
  (server, `BLOB_MAX_PARTS`), at 4 MB a bit over 40 GB – above that "Stays on this device"; a reference with more chunks is
  discarded on receipt. The server only sets limits if they are wanted: hosted per tier (`limits.fileBytes`,
  compared with the plaintext = ciphertext − 40 bytes per chunk; Free 100 MB), self-hosted only `BLOB_MAX_BYTES`
  (default: none). The quota per account (`QUOTA_BYTES` or the tier's storage) applies independently of that.
  With the tier limit, an uploader can smuggle at most 40 bytes per chunk past the limit by using excessively many chunks (with 10,000 chunks
  about 400 KB); the quota counts the real size.

## Design files

Images, fonts, styles and other files that boards use via a relative path (`<img src="hero.png">`,
`../assets/logo.svg`) and that are in the design's version folder are synced during collaborative editing
(`src/main/sync/design-assets.ts`, rules `src/shared/design-assets.ts`). Encryption, chunks, additional data,
upload, fetch, resumption and quota exactly as for attached files (the same blob path, FileSync).

- Collection (before sending a project): all files in the version folder except `design.json`, `index.html` and HTML
  (boards go via the Yjs text); no symbolic links, nothing hidden. New/changed files (size and
  modification time) are copied into the cache `<data folder>/design-assets/<project>/<sha256>`, hashed there
  and – if the content has no blob in the project yet – uploaded with a fresh key and a **random** blob identifier.
  The SHA-256 is only the identifier locally (same content under several paths or in several designs
  of the same project → one blob, one upload; fetched data is never uploaded again). So the server cannot confirm a guess
  "object X contains file Y".
- In the design's Yjs content (map `assets`, sealed like every Yjs entry) there is only the reference
  `{b, k, s, h, p}` per path: blob, key, size, checksum, chunk size. Deleting the file is synced as deleting the reference.
- Receipt: references from others are checked on read (`cleanAssetRefs`): path relative, at most 6 parts and
  240 characters, each part starts with a letter/digit (so no `.`, `..`, nothing hidden), no leading `/`,
  no `\`, `:` or control characters, NFC-normalized, only allowed extensions (images, fonts, css/js/json/csv/txt/md/
  pdf, audio/video; never HTML, never `design.json`/`index.html`), paths that differ only in upper/lower case
  only once. When storing additionally: the target must be inside the version folder, no existing part of the
  path may be a symbolic link (`safeAssetTarget`). Write next to it first, then rename.
- Fetch: into the cache (checksum as for attachments), then to the expected location in the current
  version folder. Until then the preview (`leitstand-artifact://`) delivers a placeholder for expected images
  ("Image is being transferred …") instead of 404. New versions (edited locally or from sync) carry over the files
  of the previous version.
- Limits: 30 MB per file (the designs' own limit, not that of attachments), 200 files and 200 MB per design (when sending and receiving, in a fixed order by
  path). Anything larger stays on the device and is listed as "Stays on this device" in the transfers overview.
- Locally: checksums and references including the file keys in `sync_design_assets` (like `sync_files`); not in the
  handoff to a new device, not in the version folder (a ZIP export contains no keys).
- Limits: a file deleted during sync remains as a blob on the server (still counts toward the quota, no cleanup).
  A member with write access can replace any file of a shared design (like board HTML).

## What the server sees

- Account: email address, public keys, creation time
- Devices: names (chosen by the user, e.g. "MacBook"), certificates, last contact
- Spaces and memberships including roles
- Objects: kind (project …), timestamps, sizes, number of entries
- Attached files: ciphertext size, chunk count, project and uploading account (not name or content)
- Who wrote how much when
- Which Yjs entries belong to the same doc/design (artifact mark, not which one) and restrictions per mark and account
- That an entry is a comment and which mark it belongs to (`cmt-` identifier) – not the text, location, author, whether it is a
  reply, resolved or a deletion marker

Not visible to it: names and titles, content, messages, file names and keys.

Account pages on the web (`/konto`, hosted service): the server only stores passkeys as a public key
(SPKI) along with the signature counter; they only sign in to the account pages and do not touch the personal key
(24 words) – someone with only a passkey can reach subscription, export and deletion, but no plaintext. The export
there therefore only contains ciphertext (log entries, sealed names, wrapped keys, blobs); only the app
with the keys can make it readable. Deleting the account removes the server data; copies on the devices and with people
it was shared with remain – that is beyond what a server can delete.

Deletion period: deleting an account first schedules it (grace period `ACCOUNT_DELETE_GRACE_DAYS`, default 14 days; 0 = immediately).
During the grace period all server data stays unchanged (ciphertext as before), but the account is locked for the app;
after expiry the cleanup run permanently deletes database rows and blobs (about a minute later); in
backups they remain until the end of their retention. Anyone who gets access to the browser session (email inbox or passkey)
can schedule or undo a deletion, but cannot decrypt anything; every scheduling and every
undo is emailed to the account's address.

## Threat model (phase 1)

| Attacker | Outcome |
|---|---|
| Server operator, database leak | Reads no content. Sees metadata as above. Can withhold or delete entries (availability), but cannot change them unnoticed. |
| Server or clipboard swaps the text during pairing | The code does not match (commitment before the other device's random number), an attentive human aborts. |
| Server slips in its own space key or space | Ineffective: the private space key is derived, foreign spaces are not accepted in phase 1. |
| Stolen, unlocked device | Has access. Remedy: remove the device in Settings – this ends its sign-ins and those it issued that are not yet bound to a device (bound ones appear as their own device in the list). Unbound sign-ins are valid for 15 minutes, bound ones for 180 days. A key rotation after removal comes with phase 4. |
| Stolen, locked device | The key is sealed in the keychain. |
| Whoever finds the 24 words | Has full access. Therefore: print them and store them safely, do not photograph them. |
| Sign-in via email code intercepted | Gives access to the account, but not to the content, because the key is missing. Can disrupt sync. |

Known limits of phase 1:

- Device keys do not yet sign every request. Sign-in uses a token (bearer); it is only bound to a device
  with a proof: the device signs the token with its device key. A header with a
  device identifier alone never binds.
- During setup the 24 words are in memory as a JavaScript string; it cannot be
  overwritten, only the key's bytes can (this happens even if setup fails).
- Unencrypted http only for `localhost`; names on the home network (`.local`) can be spoofed.
- After removing a device there is no space key rotation. That comes with phase 4.
- A third-party audit is pending.

## Sharing, links, organizations (phases 2–4)

The building blocks remain libsodium; nothing home-made.

- **Space**: its own random space key (32 bytes) with a version. Every member gets it as a
  `MemberGrant`: sealed to their box key with `crypto_box_seal` and signed by the issuer over
  `alraune-grant-v1\n` + space + account + role + version + BLAKE2b-256(sealedKey). The server verifies the signature but
  cannot forge it.
- **Accepting a grant** (`keyring.acceptGrant`): signature valid, for exactly this account, this space and this
  version, and the issuer is yourself, a person confirmed via safety code, or pinned for this space on
  this device. The issuer of the first accepted grant is pinned (like the first
  SSH contact). What the server reports as "admin" never counts. A key rotation by a different issuer is
  only accepted after comparing codes with them.
- **Objects**: content key per project, wrapped with the space key; on rotation every object gets a
  new content key that carries the previous versions (old entries stay readable).
- **Key rotation** after removal or leaving: new version, grants only to remaining members. Encryption only
  targets keys this device knows (granted itself or confirmed by code, signing and box keys);
  if the server reports an unknown or changed identity, the rotation aborts.
- **Safety code** (v2): from both people's signing and box keys; a box key swapped later is
  rejected on every grant (known identities on the device). "Share" and "Code matches" send the displayed code along; if
  the identity the server then delivers no longer matches it, nothing is shared.
- **Links**: their own random key, only in the address fragment (`#…`), AAD `link/<id>`. Limit: the server delivers the
  reading page; a malicious operator could deliver a version that grabs the fragment key. That is
  the limit of every E2E web view. Anyone who doesn't want that shares with people instead of via link.
- **Organizations**: an org space plus team spaces as above. New members get keys automatically from an
  admin device – with "Safety code required" only after the code is confirmed. The server cannot weaken this rule:
  the device stores it itself (default: on).
- **Emergency access**: 24 separate words per organization, derived identity as the pseudo-account `org-recovery:<org>`
  (cannot sign in). After setup the words are stored nowhere.
- **Emergency identity signed by the owner** (H-3, closed): during setup the owner signs with their
  identity key (Ed25519) `alraune-org-recovery-v1\n` + org + `\n` + identifier + `\n` + boxPublic + `\n` + signPublic
  (`endorseRecovery`, `packages/protocol/src/share.ts`). The server only accepts a signature by the requesting owner's own identity
  and delivers it with `GET /v1/orgs/:org`. An admin device only gives the emergency identity
  keys if it is already known (set up itself, derived from the words, checked earlier) or the
  signature is valid **and** comes from the key of an owner this device trusts: safety code confirmed,
  keys given to them by this device, or pinned as the issuer of the org keys (`orgs.trustedRecovery`). Otherwise
  it gets nothing, and Settings shows the reason. A replaced identity with a valid signature by a
  trusted owner replaces the remembered one (re-setup). The device remembers the replaced one as revoked: if
  the server later delivers it again (together with its old, valid signature), it is rejected.
- **Taking over access with emergency access** (`orgs.restoreRecovery`, `orgs.restoreRecoveryWords`): from 2 parts or
  the 24 words (the BIP39 checksum catches typos) the emergency identity is derived and checked against the stored one. Then the device identifies itself to the server:
  Ed25519 signature by the emergency identity over `alraune-org-recovery-claim-v1\n` + org + `\n` + own account + `\n` +
  timestamp (at most 5 minutes old; only owner/admin of the organization). The server delivers the sealed grants to
  the emergency identity (`POST …/recovery/keys`); the device verifies their signature, opens them with the emergency identity's box key,
  re-seals the space keys to its own account and registers itself with self-signed
  grants (`POST …/recovery/claim`; server: only its own account, only spaces of this organization, role at most
  the one matching the org role). After that it syncs and can grant, remove and rotate keys again. The server only sees
  sealed keys and signatures; the emergency identity's keys never leave the device and are
  deleted afterwards.
- **Author information** (`src/main/sync/author-sig.ts`): in shared spaces every own message carries, besides account and
  email, `author_sig` = Ed25519 (identity signing key) over `alraune-author-v1\n` + message + `\n` + project +
  `\n` + account + `\n` + BLAKE2b-256(content). If the own content changes later, it is re-signed before uploading.
  It is verified on display against the person's key confirmed by code, otherwise the key first seen on the device, otherwise against the key from the space's member list (the identifier must match the key): "confirmed", "not verifiable" (no signature, older message or key unknown) or "not confirmed"
  (signature does not match content or key). An already known author stays on receipt; a signature is only
  taken along if it comes from the same account.
- **Emergency access in 3 parts (2 suffice)**: on request, the 32 bytes behind the 24 words are split during setup with
  Shamir secret sharing over GF(2^8) – computed only by the library `shamir-secret-sharing` 0.0.4
  (privy-io, Apache 2.0, no dependencies, audits by Cure53 and Zellic), not home-made. A part has 33 bytes: 32 bytes
  as 24 BIP39 words (the checksum catches typos), the last byte as an index digit. The library does not verify a
  combined result; the app derives the identity from it and only accepts it if it matches the
  stored emergency identity (`orgs.restoreRecovery`). A single part reveals nothing about the words.
- **Recovery kit**: PDF in the main process (hidden window without scripts and network, `printToPDF`), only into the
  file the user chooses in the save dialog (permissions 0600). No QR code. Kits are only available during setup.
- **Read links with a password** (format `p1.`, `packages/protocol/src/share.ts`): the content is under a random
  content key C (XChaCha20-Poly1305, AAD `link/<id>`). C is sealed twice: inside with P = Argon2id(`crypto_pwhash`,
  NFC password, 16-byte salt, OPSLIMIT/MEMLIMIT_INTERACTIVE; AAD `link/<id>/pw`), outside with the fragment key F from
  the address (AAD `link/<id>/key`). Anyone who has only the address or only the password cannot get to C. Because F is on the outside,
  the server (knows the body, not F) cannot brute-force passwords offline. When opening, the parameters from the body are bounded
  (ops ≤ 10, mem ≤ 256 MiB, only Argon2id13). The creating device keeps F and C in its vault; "Update" only re-seals
  the content. Links without a password (`a1.`) stay readable.
- **Thread copy** as a read link: the same envelope, the snapshot only contains the chosen thread (flag
  `copy: true`); local paths are removed from read links.
- **Docs and designs in a read link** (`src/main/sync/link-content.ts`): the same envelope; `scope: 'doc' | 'design'` for a
  link with only a doc or design; for the whole project, `docs` and `designs` come next to the threads. Docs as
  Markdown (local paths shortened), designs as a manifest excerpt (name, group, dimensions, position; for whiteboards the elements
  and a finished script-free page) plus board HTML. Limits: the snapshot at most **3,000,000 bytes** of JSON
  (sealed base64 just under 4 MB, below the server's `MAX_ENTRY_BYTES`); a board's own images (relative address,
  only within the version folder, no links, only png/jpg/gif/webp/avif/svg) are embedded as `data:`,
  each image at most **256 KiB**, all images of a link together at most **1 MiB**; above that, for missing files and
  as soon as the snapshot with images would be too large (second attempt entirely without images), a placeholder "Image not in
  link" (count in `imagesOmitted`). If even that doesn't fit, the app refuses to create it with a hint ("share only one thread,
  one doc or one design"). Images from foreign addresses stay in the HTML, but the web view never loads them
  (CSP). `openLink` checks the shape of `docs`/`designs` like that of threads.
- **A single artifact in a read link** (`src/main/sync/link-artifact.ts`, `scope: 'artifact'`, field `artifact`): the same
  envelope, only that one artifact, nothing else from the project. HTML pages without scripts (script/noscript/base, on… handlers,
  `javascript:` addresses removed), own stylesheets (only the version folder, no links, together at most
  512 KiB) and images (limits as for boards) embedded. PDF and images as base64, file at most **2,200,000 bytes**
  (base64 just under 2.94 MB, below the snapshot limit); above that the app refuses with the size. PDF only if it starts with
  `%PDF-`. `openLink` checks the shape: kind from a fixed list, images only with an image MIME type, PDF only `application/pdf`.
  Live and script pages: captured DOM state (input values, canvas as image, CSSOM styles) from the preview or an
  invisible window; scripts are removed afterwards anyway. A live page's state contains what its connectors
  loaded – the dialog says so before creating. "Link follows the latest version" only re-uploads on the creating
  device (the keys stay there), same address and same key.
- **PDF in the web view**: `blob:` address with the fixed type `application/pdf` in a frame, shown by the browser's PDF viewer.
  For this the CSP allows `frame-src blob:` and `object-src blob:` – no foreign addresses. Board frames without
  scripts cannot create `blob:` addresses.
- **Board HTML in the web view** is foreign content in the server's origin. It only runs in `<iframe sandbox="">`
  (empty list: no scripts, opaque origin of its own, no forms, pop-ups or top navigation) with
  `srcdoc` (nothing is loaded; `server/web/board-frame.js`). The frame inherits the page's CSP: inline scripts and
  event handlers are blocked by that too, `frame-src blob:` prevents foreign embedded pages. So that boards
  look as designed, the CSP allows inline styles (`style-src 'unsafe-inline'`) and `data:` for images and fonts
  – never for scripts, never foreign addresses. Remaining risk: CSS tricks in the board can distort the preview's appearance,
  but cannot execute anything or send anything out. Without the "Run scripts" option, interactive prototypes in the
  web view are only a still image.
- **Pages and boards with scripts in a read link** (option "Run scripts" per link, on by default when creating; list
  `share.linkScripts` in the creating device's settings, also applies to updating and following; links from
  before the option stay without scripts; cannot be toggled after creation – create a new link instead). With the option,
  an HTML page without live runtime keeps its scripts (own script files from the version folder embedded, no
  links, together at most 1 MiB, `<base>` removed; for boards from the board folder; foreign `src` stay and load over https;
  with server capability `link-files` instead: page unchanged plus the version folder's files as `LinkFile` inside the
  same sealed body – no new plaintext for the server, only a larger opaque body up to `MAX_LINK_BYTES`), field
  `artifact.scripts` or `design.scripts`. The web view shows them in `<iframe sandbox="allow-scripts">` – **without**
  `allow-same-origin`, `allow-top-navigation`, `allow-popups`, `allow-forms`, `allow-modals` – with the frame page
  `/l/assets/frame.html` (`scriptFrame` in `server/web/board-frame.js`). It has its own CSP (`FRAME_CSP` in
  `server/src/share-routes.ts`) like the app's preview (`OPEN_CSP`): inline scripts, `data:`/`blob:`, `unsafe-eval`,
  WebAssembly and everything over `https:` (libraries from CDNs like three.js, fonts, images, network – since 21.12.2026 at
  Marcel's request, so designs with any libraries run), but no frames, `form-action 'none'`,
  `base-uri 'none'`, `frame-ancestors 'self'` and `X-Frame-Options: SAMEORIGIN`. The web view page itself only allows
  `frame-src 'self' blob:` for this. The frame page writes the content via `document.write` after receiving it exactly
  once via `postMessage` from the embedding window (sender checked via `e.source`; the web view
  only sends to this frame's `contentWindow`). The response's CSP still applies to the written document.
  **Threat model:** whoever creates a link gives foreign code execution at the reader – in the reader's browser, in an
  opaque origin (`origin` is `null`). It reaches neither the web view's DOM nor its address with the
  key in the fragment (the frame's address is `/l/assets/frame.html` without link ID or key, referrer is
  off), no cookies or storage of the server, no forms, no navigation of the main window, no pop-ups.
  What remains: CPU time (an infinite loop hangs the frame), network over https (the page can send content of the
  snapshot outside and reveals the reader's IP to the target – the reader has the snapshot anyway,
  the key stays outside) and phishing looks within the frame – the web view
  says "Interactive as in the app" behind "Info" in its bar. `postMessage` to the parent window is possible; the web view only evaluates
  the one ready message from there. Live pages (`alraune.json`, connectors, storage, questions to Claude) never run
  in a link: they stay at the captured state without scripts, with a notice. The frame may navigate itself to other
  addresses of the server (still in the sandbox, without the key): link and account pages forbid
  embedding (`frame-ancestors 'none'`, `X-Frame-Options: DENY`), the API only delivers JSON into the opaque
  frame, which the web view does not read. Servers without the `link-scripts` capability (`/v1/info`, even if it is currently
  not reachable) have no frame page: the app uploads no scripts for them and stays with the rendered state as before.
- **Importing docs and designs**: design manifests go through the same check as own ones (`parseManifest`: IDs,
  dimensions, elements), at most 60 boards of 2 MB each; whatever doesn't pass is left out. Imported docs carry
  `link` as the version author, imported designs the source "Link" (address without the key) – external content, not from the
  user of this device.
- **Importing a link** (`src/main/sync/link-import.ts`): the app only fetches the sealed body from the address's server
  (without sign-in, without cookies, no redirects) and decrypts locally with the fragment key – the same check as
  the web view (`openLink`, password parameters bounded). The result is a new, purely local project with no connection to the
  original; the server only learns that the body was fetched.
- **Expiry** is enforced by the server (410 after expiry, content removed immediately on cleanup). It is not cryptographic
  protection: anyone who opened or imported the link before expiry keeps the content.
- **Guest** is a separate role (ranked like Comment), only in spaces with exactly one project; the member list
  shows a guest only the owners and themselves. Guests cannot create links (server 403, the app hides it); if someone is
  demoted to guest (or reader), their existing links deliver nothing as long as they have no write access.
- **Sign-in with a company account (OIDC)** on your own server: authorization code with PKCE, id_token check in the server
  (`server/src/oidc.ts`). It only replaces the email sign-in; the end-to-end keys stay untouched. The app
  shows a code that the person types on the server page after signing in with the provider (5 attempts,
  10 minutes); only then does the session go to the waiting device. Pending processes are stored in the server database.
- **Foreign spaces** never attach to an already existing local project (otherwise a project that was left and continued privately
  could be siphoned off).

Known limits of phases 2–4:

- First contact is trust on first use: anyone who doesn't compare the code may share with an impostor.
  The app asks for the comparison before every share.
- Author information: if an author's key is neither confirmed nor known, it comes from the member list that
  the server delivers. A server colluding with a member could then make a forgery appear "confirmed";
  not with a compared safety code. What is signed is the account, not the displayed email (it is only for display and stays fixed after the first
  receipt). Older messages without a signature and people whose key the device does not know stay "not
  verifiable". A signature does not say whether the message is unchanged if the author edited it themselves – only
  that the current version comes from them. "Not confirmed" does not distinguish between a forgery and an
  edit by an older program without signatures.
- Project instructions are synced; a member with write access can thereby change the instructions under which another
  member's agent runs. Be careful with people you don't trust.
- Between removal and key rotation, other devices keep writing with the old version until an admin device is online.
- After a key rotation a project can no longer be moved (server: 409 `history`).
- Taking over emergency access (on any device, not only new ones): the grants to the emergency identity are
  signed, but their issuer is not checked against confirmed people – otherwise the takeover would fail exactly
  when the owner is gone and was never compared. It never replaces already existing space keys. A malicious server could seal a self-generated
  space key to the (publicly known) emergency identity and sign it with a key of its own.
  Such a key opens no real content – but the server could read new projects that are put into this space afterwards.
  The remedy is comparing safety codes with the remaining members after taking over.
- Private → shared: the server only deletes the private versions if every entry of the project comes from devices of the
  moving account (otherwise an admin could delete someone else's history via the detour "first private, then back").
  If the project was already shared once, the log stays, and older private versions in it may be readable for the new members.
- Emergency access: if the device already has all space keys, it reports success without asking the server – even if the
  account has since been removed and the key rotation has not run yet. Registration on the server (`/recovery/claim`)
  runs without a transaction: if one space fails, the ones registered before stay (only the own account, self-signed).
- Company-account sign-in: the cap on open sign-ins (5000) applies to the whole server; someone with very many addresses
  can exhaust it for 10 minutes.
- Blocking real harnesses in test instances is a safety net, not a boundary: it recognizes the CLIs by file name
  (without extensions like `.exe`) and only covers remote runs over SSH via the check script.
- The proof with the emergency identity is valid for 5 minutes and not bound to a server nonce; it could only be intercepted
  without TLS, and it only allows something for the signed-in account itself anyway.
- Parts are not signed individually; forging a part only makes combining fail.
- Emergency access set up before the signature existed has no owner signature: admin devices that
  don't know it yet no longer give it keys until the owner sets up emergency access again. Devices that
  accepted it earlier without checking keep it.
- A private project only follows a move to another space if its content key stays the same (that is how
  an own device moves it). Anyone who does not know the private content key – including a member of a foreign
  space together with the server – cannot pull a private project into their space.
- The safety code (v2) covers both people's signing and box keys.
- Password links: anyone who knows the address can guess the password offline (Argon2id slows this down but doesn't prevent it). The
  password is a second hurdle, not a replacement for keeping the address secret. It cannot be changed or removed.
- The "Allowed harnesses" policy is a rule for the members' apps (cooperative clients), not a lock:
  runs happen on the devices, the server only stores and distributes the list and does not see what a device
  works with. A modified app can bypass it. The UI and docs say so.
- Guests and email addresses: the member list shows a guest only the owners (contacts) and themselves –
  so they deliberately see the owners' addresses. This cannot be enforced for messages: every shared message
  carries the author including `author_email`, end-to-end encrypted. The server cannot filter that; anyone allowed to read the project
  (including a guest) receives the authors' addresses. The app only shows a guest names from
  the (filtered) member list, never `author_email` – the information is still on the device.
- OIDC code entry: if someone gets a person to type a code they supply, entering the code doesn't help either
  (as with every device code flow). The page warns about this; the app only shows the code to whoever started the process.
- Author information: a message without a signature under someone else's account only shows "not verifiable" (older messages have
  no signature). An own message is only re-signed after local editing (flag from repo.updateMessage),
  never a received version. Messages received without a valid author in shared projects (any role) count as "Another person".
- Harness transcripts mark other people's messages (including their agent and coordinator messages) as "not an instruction to you". A received message
  that carries the own account only counts as one's own with a valid own signature (otherwise "unknown", also in the transcript).
  Legacy: messages received without an author before this check stay unmarked.
- Shared version: attachment paths and command lines are dropped, local paths in every shared message are shortened to the
  file name (the location is dropped): Unix only under known roots (`~`, `/Users`, `/home`, `/Volumes`, `/private`,
  `/var/folders`, `/tmp`, `/root`, `/mnt`, `/media`, `/srv`, `/opt`), Windows (`C:\…`, also double backslashes,
  `C:/Users/…`, UNC), `file://`. Routes, regex literals and links like `/api/v1/…` stay. Not covered: paths
  with spaces (the part before the space may remain), relative paths, `~user/…`, paths directly after
  letters/digits; `/Users/<name>` alone becomes `<name>`. The share dialog says what is not included.
- The shared version (and thus the author signature) changed with this path shortening: messages signed before
  2e07c6d+1 that contain paths count as "not verifiable"/"unknown" afterwards. The signature had not been
  shipped yet; therefore there is no version marker.
- OIDC: accounts are tied to the email, not to (issuer, sub). If the provider reassigns an email, the new
  person lands in the old account – without the key they still cannot get to the encrypted content.

## Individual pieces (artifact, doc, chat)

Code: `src/main/sync/pieces.ts`, record `src/main/sync/records.ts` (field `piece`), table `share_pieces`
(migration `sync-5-share-pieces`), UI `components/share/ShareDialog.tsx` (`usePieceHull`).

A single piece is shared without creating a new server path or a new key model: it gets its
**own envelope project** (`hull` in the code; not the ciphertext envelope from "Envelopes" above) – an ordinary project object with its own content key that contains only this piece.
The envelope goes through the same path as every project (private space → its own shared space or the space of an
organization/team, grant with signature and safety code, roles, read links, removal with key rotation).
The server sees one more object and nothing else; that it is a single piece is only stated in the encrypted
project record:

```
{ t: 'project', v: { id, name, color, instructions, created_at, updated_at, piece?: { kind: 'artifact' | 'doc' | 'thread', id, origin } } }
```

- `origin`: where the piece was before (project ID or `prj_inbox`). It is only evaluated on the device that created the envelope,
  and for envelopes from the own private space (`share_pieces.trusted`): then the piece appears there, otherwise
  under "No project". Shared pieces always appear under "No project" for recipients and on your own other devices
  – the sender chooses the origin, and could otherwise inject their piece into a project both have. It
  still stays verbatim in the record (same checksum).
- Without `piece`, the checksum of ordinary projects stays unchanged (no re-upload).
- **Only on creation**: a device only accepts `piece` with the first record that creates the project. A later
  version cannot turn an ordinary (shared) project into an envelope after the fact and thereby hide it from the other members.
  Fixed shape: kind from the list, IDs `[A-Za-z0-9_-]{1,80}`, chats only with `origin = prj_inbox`.
- Envelope projects appear in no project list (`projects.list`, search, move targets); a chat in an envelope stays a
  chat without a project (`isInbox`: its own scratch folder, no Git, no worktree – also for the recipient).
- An envelope that never got a sync object (dialog opened, nothing shared) is dissolved on close: piece back,
  envelope gone – even if the dialog disappears another way. Whatever remains anyway (crash) is cleaned up on the next start
  (`releaseStale`), but only envelopes this device created that were never synced (`share_pieces.local`;
  the first sync object clears the marker). Synced and received envelopes stay, even if the sync object later
  goes missing (sign-out, leaving) – then as a local copy.
- Individually shared chats do not move via device handoff (the handoff rejects envelopes); they arrive via sync.
- "Only this piece" from a project only works as long as the project is not shared with others: otherwise the piece would
  move out of the object the other members have. Chats from projects can only be shared as the whole project or as a copy.

Limits: older apps don't know `piece` and show the envelope as a small project with one piece. Anyone who moves a piece out of
an envelope into another project takes it out of the share (the envelope stays empty and invisible).

## Storage only (without a server)

Your own devices sync via a folder (iCloud Drive, Dropbox, network drive) or an S3-compatible bucket.
There is no authority that checks or orders anything; everything here has to hold up against arbitrarily manipulating storage.

Code: `src/main/sync/storage/` – `backend.ts` (folder: temp file + fsync + rename), `s3.ts` (own SigV4, no SDK),
`format.ts` (file format), `store.ts` (read/write/compact), `sync.ts` (connection to the engine), `pairing.ts`.

### Keys

- Storage key = `generichash("alraune-store-key-v1\n" + storeId, private space key)`. The private
  space key comes from the identity, i.e. from the 24 words: the same words open the same storage.
  `store.json` only contains `storeId` and a check value (`storeCheckOf`) so that wrong words are noticed immediately.
- Each device has its own Ed25519 pair. Device ID = `"d" + b64(generichash(12, signPublic, "alraune-store-device-v1"))`.
  The certificate (device signed by the person) is stored encrypted with the storage key in `device.json`;
  the signature is checked, that the signer is the own identity, and that the ID matches the key.
- Records stay sealed with their object's content key as with the server; the segment is a second
  envelope around them.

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

(In the layout above: `store.json` holds the storeId and a check value; each device folder holds its certificate
(encrypted), a signed manifest with head, chain value and latest snapshot, a signed read position per other device,
segments, snapshots and attached files (encrypted as with the server, plus `done.json`); `pairing/` holds pairing data,
deleted after completion or after 1 h.)

Each device writes only to its own folder. No titles, names or paths appear in file or folder names; the test
"names and contents reveal nothing" checks every name against a list of allowed patterns and every byte for plaintext.

### Segment

Header `alraune-store-seg-v1\n<t>\n<gerät>\n<seq>\n<prev>\n<hash des Chiffrats>` (type, device, sequence, previous
chain value, hash of the ciphertext), Ed25519-signed; content XChaCha20-Poly1305 with AAD
`alraune-store/<t>/<gerät>/<seq>`. Chain value = `generichash(header)`; the `prev` of the first segment is `genesis`. A
snapshot (`t = snap`) has the same envelope; its `prev` is the chain value of the head it continues from. Readers check,
in order, the device's signature, the position (seq and file name), `prev` against their own read position and, before
applying the last segment, the chain value in the manifest.

### Reading

Triggered at the configured interval (default 60 s), immediately when the app gains focus (at most every 5 s) and after
the device's own writes. Per device:

| Case | Behavior |
|---|---|
| Segment missing, covered by a snapshot | Read the snapshot, then continue |
| Segment missing or half-written, iCloud placeholder (`.name.icloud`) | "Not there yet", retry later; notice only after 15 min |
| Signature, position or chain wrong | Device is skipped, warning |
| Manifest head lower than own read position | Rollback detected, nothing applied, warning |
| Same head, different chain value | Fork detected, warning |
| Conflict copies (`… (1).seg`, `conflicted copy`) | Ignored; deleted in the device's own folder |
| Entry belongs to a project/thread that only another device brings along (new device reads B before A) | Parked (locally, still sealed, at most 2000), re-applied after all devices have been read and in later passes |

Merging uses the same machinery as with the server: records by `at` + hash (future timestamps are capped to "now"),
docs/designs/whiteboards via Yjs.

### Compaction

After 100 of its own segments, a device writes a snapshot of its entire state. Its own segments are only deleted once
the snapshot covers them **and** every other known device has read them according to its `read.json`. A device that
was offline for months then reads the snapshot and the rest.

### Honest limits without a server

- **Rollback** is only noticed by a reader that has already seen the newer state. A new device that is presented with
  an old (validly signed) state does not notice.
- **Deleted segments** look like "not arrived yet". Anyone with write access to the folder can prevent syncing, but
  cannot inject anything.
- **Twin chain**: If someone writes two chains with the device key, intermediate states of the second chain can be
  applied before the chain value in the manifest reveals the divergence. Without the device key this is not possible.
- **No revocation**: "Remove" deletes a device's folder. A lost device that still has its key can register again. The
  only remedy is new words and a new store.
- **Attached files** are never cleaned up in the store. Their IDs are random; integrity comes from the sha256 in the
  sealed reference, not from the store.
- **Ordering** via `at` depends on the devices' clocks (as with the server, but without server time as a cross-check);
  per record, `at` always increases (see above), so wrong clocks only decide true concurrency.
- **Hard abort** between segment/manifest and the device's own state: the device records the new state before the
  manifest (`appending`) and adopts its own manifest on the next sync instead of registering as a new device. Writing to
  the folder is atomic; if it fails (disk full), no temp file is left behind.
- **Still visible**: number of devices, number and size of segments and files, file timestamps.
- **Clearing the old store** after a move is only offered by the app for a store in which this device was registered.
  Someone who has merely selected a folder (key still missing) cannot delete it this way. Write access to the folder
  itself of course still allows it – this is a usability limit, not a protection.
- **Moving means a new key**: At the new location, new 24 words are created; the old ones only open the old store.

### Pairing without a server

The same protocol as with the server (offer, challenge, code comparison, sealed answer); instead of a mailbox on the
server, `pairing/<id>/{challenge,reveal,answer}.json` is used. The offer contains `store:<storeId>` instead of a server
address. The six-digit code binds both sides; someone who only has the folder cannot open the answer.

### Credentials

The S3 secret and the device key are kept in the vault (`safeStorage`, key `store`). In test instances
(`LEITSTAND_TEST=1`) the file-based substitute in the test data folder applies; the keychain is never touched there.

## Live artifacts (stage 1)

- The page never sees credentials: calls go through the broker in the main process, which inserts the stored headers,
  environment values and OAuth tokens like the connector proxy does. Error messages pass through `redact`.
- Response cache `<dataDir>/runtime/cache/<artefakt>.json`: each entry is encrypted with the same `SecretCipher` as the
  connector secrets (`secretCipher()` in `hub/connectors.ts`, `safeStorage` in the app). The entry key is a SHA-256 over
  server, tool and input – inputs are not stored in plaintext. Unreadable (other device, other key) = not present. Older
  than 24 h or over 2 MB: discarded.
- Consent (`consent.json`) and log (`log/*.jsonl`) are not encrypted but contain no content: artifact ID, checksum,
  allowed tool names; tool, time, status, duration, size. Files with mode 0600.
- None of this is synced or shared: consent applies per device and user; in a team, everyone consents themselves and
  uses their own connectors.
- Limit: encrypted storage protects against reading the file, not against an attacker with access to the running app
  or the keychain.

## Live artifacts (stage 2): page storage

- Entries (`artifact_store`) go into the encrypted project log like docs and designs, as Yjs documents
  `store:<artefakt>` and `storeadmin:<artefakt>`; the server only sees the tag `artifactTag(objekt, doc)` (BLAKE2b over
  object and document key), never paths, contents or owners. Two documents instead of one, so that a later check on the
  server (stage 3) can tie "only admins write" to the tag.
- `owner` in the entry is the account ID from sync or `local` – not signed. A person with write access can therefore
  overwrite other people's entries with a modified app; the `owner` rule protects against pages and accidental changes,
  not against malicious team members. Since stage 3 (below), entries are signed.
- Locally, the storage lives unencrypted in the database like the rest of the project data.

## Live artifacts (stage 3): signed storage

- Every entry in shared spaces carries `sig`: Ed25519 with the identity key of `by` over
  `"alraune-store-v1\n" + Projekt + "\n" + Artefakt + "\n" + Bereich + "\n" + Pfad + "\n" + owner + "\n" + by + "\n" + at
  + "\n" + (deleted ? 1 : 0) + "\n"` (project, artifact, area, path, …) and BLAKE2b-256 of the canonical JSON of `data`
  (`sync/store-sig.ts`). The area (`store`/`storeadmin`) is included so a signature cannot move between the documents;
  path and artifact so it does not fit another entry.
- Recipients verify against the key from the member list (confirmed → known → list, as with comments) and the role in
  the space; they only accept a newer `at` (no replay of old, validly signed versions). An `owner` entry overwritten or
  deleted by someone else is discarded, as are admin entries from non-admins.
- Deletion is a signed tombstone. Absence from the Yjs state deletes nothing – otherwise any member could remove other
  people's entries by omitting them.
- Admin storage runs under its own prefix `yjs-s`; the server only accepts it from owner/admin (append and compaction).
  This is the only check the server can perform itself – recipients verify owner entries and signatures.
- Limit: the check is done by the app. The server still only sees tags; a stage-2 device adopts entries without
  checking. Unsigned entries are only accepted as new ones, never to overwrite.
- Private data (`users/<ich>/…`) never leaves the device.


## Live artifacts (stage 4): rooms

- Room messages between devices are sealed with the content key of the project object (`sealJson`, aad
  `alraune-room-v1\n<objekt>\n<marke>`, `kv` = key version). The server sees the object ID, a tag
  (`artifactTag(objekt, 'room:<artifact>/<raum>')`, not reversible without the key but identical for the same room) as
  well as size, time and account of the message. It stores nothing.
- Who may send which event (readers only presence, admin topics) is checked by every app on receipt against the
  sender's role in the member list; the sender (account) is set by the server. A member with a modified app can thus
  send events that other apps discard – they do not reach honest apps. Members read all messages in their room; guests
  and strangers cannot get in.
- Messages are not signed: within one account, any connection can act as any instance of that account, and a dishonest
  server can set the sender account freely – i.e. fake an admin's events (admin topics are not protected against the
  server). It cannot read the contents. Someone removed from the space can listen in at most until the next check
  (≤ 3 minutes); new keys after removal exclude them anyway.

## Live artifacts (stage 5): secrets for live pages

- Values are stored in the setting `runtime.secrets`, encrypted with `secretCipher()` (safeStorage, like connector
  secrets); never synced, never sent to the UI (only names, hosts, date). Observed calls for refreshing
  (`runtime/watch/`) and responses (`runtime/cache/`) are encrypted as well.
- The page never sees a value: placeholders are only substituted in the main process, only for hosts the vault allows,
  and never in the URL. Confirmations show the placeholder. Responses are redacted (plaintext, URL/Base64 form, JSON
  escaping, entire substituted headers). Converted or re-encoded echoes are not detected – an allowed service can
  therefore return the value in altered form.
- The iPhone only receives what the page would also receive on the Mac (redacted responses); execution happens on the
  Mac.

## Tests

- `tests/store-format.test.ts`: segment format and tampering (signature, position, chain, twin, rollback, foreign
  manifest), half-written files, placeholders, conflict copies, compaction with read position, a stranger reads
  nothing, SigV4 equal to the server version
- `tests/storage-e2e.test.ts`: three engines over a shared folder and – with `ALRAUNE_TEST_S3` – over MinIO: pairing,
  24 words, concurrent changes, Yjs, attachment, long offline + compaction, new device via snapshot, aborted write,
  conflict copy, placeholder, names without content, move store → local → new folder
- `tests/protocol.test.ts`: test vector, round trips, typos, tampering, wrong person, device certificate, pairing code
  and safety code
- `tests/sync-records.test.ts`: what is synced, without paths; arrival without duplicates; newer wins
- `tests/recovery.test.ts`: words → identical identity (also pasted with numbering), typing aid, shares (any 2 of 3,
  duplicate, typo, wrong index, foreign setup), kit contents
- `tests/org-recovery-e2e.test.ts`: split emergency access, confirm, restore from 2 shares; owner gone → admin takes
  over with 2 shares and reads the projects (server database without plaintext); server injects a foreign emergency
  identity (invalid, foreign or missing signature) → rejected, no keys (real server)
- `server/test/orgs.test.ts`: signature on deposit, proof of the emergency identity (wrong signer, foreign account,
  expired, admins only), registering only for one's own account, own signature, organization spaces
- `tests/sync-e2e.test.ts`: two test instances with their own data folders against a real server
- `tests/file-sync.test.ts`: parts (round trip, wrong position/part count/blob/key, tampering), checking foreign
  references and file names, what would be uploaded at all (no links out of the attachment folder)
- `tests/file-sync-e2e.test.ts`: two people, several MB back and forth against a real server with folder storage and –
  with `ALRAUNE_TEST_MINIO*` – against MinIO; only ciphertext in storage, resume, cancel, modified part
- `tests/design-assets.test.ts`: path rules against malicious references (`..`, absolute, links, HTML, duplicates …),
  capture in the version folder, Yjs mapping, storage at the recipient, placeholders, one blob per content
- `tests/design-assets-e2e.test.ts`: image in Alice's design → at the same place for Bob (real server), only
  ciphertext in storage, same content once, Bob re-uploads nothing, deletion propagates
- `tests/author-sig.test.ts`: author signature (round trip, tampering, foreign key, re-signing, receipt) and display
  logic of the author line
- `tests/share-unit.test.ts`: shares (foreign, tampered, wrong version/account, first contact), rotation, links
- `server/test/rights.test.ts`: per-artifact rights (SQLite/Postgres) – block for account and `*`, batch rejected
  entirely, bypass without tag, compaction (snapshot and deletion), management only owner/admin, removal cleans up
- `tests/artifact-rights-e2e.test.ts`: two people against a real server – "Read only" on a doc: nothing sent, server
  403 (with and without tag), forgery under a foreign tag discarded, design next to it unaffected, lifting, `*`
- `tests/comments-e2e.test.ts`: two people against a real server – comment and pin with author, reply and resolve by
  Bob with "Comment only" (edits do not arrive), Yjs under the comment identifier, foreign author, foreign tag, foreign
  edit and deletion discarded, edit/delete by author and owner, "Read only" → 403
- `tests/comment-guard.test.ts`: main process – commenting allowed with "Comment only", not with "Read only"; others'
  comments cannot be changed, deletion only by owner/admin, deletion note
- `tests/share-e2e.test.ts`: two people against a real server – code binding, sharing, loading history, authors, link,
  reader role, removal with rotation, organization with mandatory code
- `tests/link-content.test.ts`: snapshot with doc/design/project, image limits, path escape and symlinks, size limit,
  shape validation, adoption (foreign)
- `tests/link-docs-e2e.test.ts`: link with doc and design against the real server; with
  `ALRAUNE_PLAYWRIGHT=<path to playwright-core>` additionally in Chromium: content visible, no board script runs
  (inline, event handlers, script from the same origin), the counter-check without `sandbox` does run the script
- `tests/link-scripts-e2e.test.ts`: calculator page with its own script file against the real server; with
  `ALRAUNE_PLAYWRIGHT` in Chromium: computes (23 × 3 = 69), reads neither the parent window nor its address/fragment,
  `origin` `null`, no cookie/storage, fetch/image/form/top navigation/pop-up blocked, no hit on the server
- `server/test/web-board-frame.test.ts`: empty sandbox list before `srcdoc`, `allow-scripts` only in the script frame,
  no other `allow-*` in the code, content only to its own frame, CSP directives of both pages
