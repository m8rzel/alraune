# Sharing and sync

Status: phase 1 of 4 (December 18, 2026). Technology and keys: [CRYPTO.md](CRYPTO.md). Server: [server/README.md](../server/README.md).

## Principle

The app does not need a server. The default is **Local only**: no account, no connection, no key dialog at startup –
exactly the behavior from before. Sharing and sync are always a deliberate decision, project by project.

## Storage location for shared content

Settings → **Storage & keys**:

| Choice | What happens |
|---|---|
| Local only | Nothing leaves the device. |
| Storage only | Your own devices via a folder (iCloud Drive, Dropbox, network drive) or an S3 bucket. No server, no account. |
| Own server | A self-hosted sync server (Docker, `server/`). No limits, all features. |
| Alraune Cloud | The same technology as a subscription service. Address defined centrally in `src/shared/cloud.ts` (`CLOUD_URL_DEFAULT` = `https://cloud.alraune.work`, payment via the Stripe sandbox for now); without an address the button would be visible but disabled. `LEITSTAND_CLOUD_URL` (tests, local cloud) replaces the address. Flow: sign in as with your own server, tier under "Account", "Upgrade"/"Manage account" open the server's account pages in the browser, already signed in. |

Switching back to **Local only** disconnects and forgets the account, keys and sync state on this device.
Projects, chats and messages are kept in full.

### Storage only

1. **Storage only** → **Choose folder …** (or S3: address, region, bucket, credentials). The app creates
   `alraune-store-v1` in it.
2. First device: **Generate key**, 24 words, three to confirm. Switch on projects.
3. Additional device: choose the same folder, then **pair** (paste text or QR on the first device, compare the
   code) or enter the 24 words.

Can: sync your own devices – projects, chats, docs, designs, whiteboards, attached files – end-to-end
encrypted. Cannot: share with other people, permissions, organizations, links, live simultaneous editing.
Changes arrive once the cloud service has carried them to the other device and the app checks (configurable
from 15 s to 15 min, immediately on opening). Technology and limits: CRYPTO.md "Storage only".

**Migration**: when switching the storage location, the enabled projects are remembered and switched on again at the new
location, even across an intermediate stop at "Local only". The old storage is left untouched; a notice offers
**Empty old storage** (with confirmation) or **Keep**. Emptying is only offered for an old folder/bucket in which
this device was registered, not for an old server. There is no direct switch folder ↔ S3: first
**Local only**, then the new location (this is also stated under "Storage"). The new location gets a new key (new 24
words); the other devices pair again there.

WebDAV does not exist (yet) as a separate target. A WebDAV drive mounted via Finder/Nextcloud client works as a
folder. Rationale in the verification report (VERIFIED.md).

## Flow for one person (phase 1)

1. Enter the server address, **Connect**.
2. Email address, sign-in code from the email (on your own server without email delivery it is in the server log).
3. **Generate key**: 24 words. Write them down or save them as a PDF, then enter three of them to confirm.
   After that the words are stored nowhere – neither in the app nor on the server.
4. Switch on projects individually. Included: the project, chats, messages, docs, designs, whiteboards and files explicitly attached to one of your own
   messages (encrypted, in 4 MB chunks, with no fixed size limit in the app; on the hosted service the tier's limit
   applies, e.g. Free 100 MB per file; on your own server only a configured `BLOB_MAX_BYTES`). Never included: files from the folders, logins,
   keys, local paths.
5. Additional device: sign in, then **pair** (paste QR or text from the new device on the old one, compare the six-digit code,
   confirm) or restore with the 24 words.

On the other device a synced project lands in `<data folder>/geteilt/<id>`, because the first device's folder
does not exist there.

## What the server sees

Email address, device names (e.g. "MacBook" – readable so the device list works without a key), number and
size of entries and attached files, timestamps. No titles, no content, no file names, no paths. The end-to-end test verifies this against the raw server database.

## Limits in phase 1

- Several people can edit docs, designs and whiteboards at the same time without loss (Yjs, see CRYPTO.md
  "Simultaneous editing"): text character by character, boards and elements piece by piece. Every incoming state becomes a
  new version; the doc editor, design editor and whiteboard show "Also being edited by …" and merge when saving
  on an outdated state (on a collision at the same element with a notice about which version applies). Limits there.
- If two devices change the same thread or project before they have synced, the version uploaded last
  wins as a whole (no merging of individual fields). A local change that has not been uploaded yet
  is never overwritten from outside.
- Ordering relies on the uploading device's clock, but always ascending per record: a new
  version gets at least the timestamp of the one known here plus 1 ms. If a clock is hours or days behind, its
  change still wins over what it replaces; if a clock is ahead, the others keep accepting its later changes
  (only timestamps more than 400 days ahead count as "now"). Only for truly simultaneous changes to
  the same record does the wrong clock decide.
- Clock and server: processes the server checks (sign-in via the company account, expiry of read links, proof of
  emergency access) are computed by the app using the server's clock (Date header of the responses). An S3 storage ("Storage
  only") rejects signatures from a wrong clock; the app then learns its clock from the rejection and retries
  once, otherwise the message says the device's clock is wrong.
- Robustness (abort, server restart, full disk, very large projects): docs/VERIFIED.md, section Robustness.
- A thread's run status stays on the device where it runs.
- Attachments have no fixed size limit; they are sent encrypted in 4 MB chunks. Limits only exist: on the hosted
  service per tier (Free 100 MB per file), technically 10,000 chunks per file (a bit over 40 GB), on the server at most 3,000
  uploaded chunks per account per 10 minutes (about 12 GB – only slows down abuse, disabled with `RATE_LIMITS=false`). Not
  attachment limits but display or tool limits, because these things are held entirely in memory: image preview up to
  12 MB (larger images open without preview), page count only for PDFs up to 50 MB, images from the harness's tool results
  up to 10 MB (they arrive as Base64 in the output stream), library files up to 50 MB, images in designs up to 30 MB
  per file (200 files, 200 MB per design), bundled side files of an HTML page up to 50 MB per version.
- Every sync checks every record of a project; measured with 300 threads and 20,003 messages: 0.15 s
  (SQLite) or 0.3 s (Postgres) for a sync without changes (see VERIFIED.md, Robustness).

## Pricing model (phase 3)

Limits apply only to the hosted service, never in the code: self-hosted, everything is available. Prices are set in the
service's configuration (values: `server/README.md`, section "Tiers and billing").

| Tier | Price (default) | Scope |
|---|---|---|
| Free | free | 2 devices, 1 GB, files up to 100 MB, sharing with 3 people per space, 3 links |
| Pro | €6/month, 2 months free with yearly billing | unlimited devices and sharing, 50 GB, 50 links |
| Team | €10 per seat per month, 2 months free with yearly billing | like Pro plus organizations, seats as booked |
| Enterprise | on request | no limits |

- **Seats** (Team): when booking, as many as your organization uses; change in Settings → Subscription,
  prorated for the rest of the period (fewer seats as credit), with a price preview. Not below the occupied
  seats. If all booked seats are occupied, the invitation says exactly that ("more seats under Subscription") instead of offering an upgrade.
- **Cancellation** takes effect at the end of the period; until then the tier applies, and the cancellation can be undone.
- **Failed payment:** the tier continues during a grace period (default 7 days, notice with date in the app),
  then Free until the payment is settled.
- **Downgrade without data loss:** above Free's limits the account is read-only – reading and export work,
  writing or uploading anything new does not (clear message in the app). Freeing up space or booking again lifts this.
- **Invoices** in Settings → Subscription; EU VAT via Stripe Tax as a switch.
- Payment provider behind an interface: fully tested against a mock; the Stripe integration is built and
  tested against a local replica, but has never run against Stripe itself.
- **Largest file** per tier (`limits.fileBytes`, default Free 100 MB, otherwise only the server limit); as with
  storage, the tier of the space's owner is what counts.
- **Version compatibility** app ↔ server: apps that are too old get "Please update …", servers that are too old "The server is
  older …" (server/README.md, section Operation).

## Licenses

App and protocol package: Apache 2.0 (`LICENSE`, `packages/protocol/LICENSE`). Server: AGPL 3.0 (`server/LICENSE`).

## Phases

| Phase | Content | Status |
|---|---|---|
| 1 | Keys, sync for one person, server in Docker, storage location setting | built |
| 2 | Sharing with people and via link (key after `#`), safety code | built |
| 3 | Hosted tiers, subscription page, payment mock; seats, cancellation at period end, grace period, read-only, invoices; Stripe against a local replica (without an account) | built |
| 4 | Organizations: roles, teams, inviting, removal with key rotation, emergency access, policies | built |

Added later: moving a project into an organization and back (share dialog, Settings → Organization),
recovery kit as PDF and restoring with 24 words on a new device, the organization's emergency access in
3 parts (2 suffice) – with 2 parts a (new or remaining) admin account regains the
organization's keys, even if the owner is gone; the emergency identity is signed by the owner, and admin devices
verify this before giving it keys –, author on other people's messages with signature, "Shared with me" in the sidebar,
share button in project, thread and artifact, thread as a copy via link, notice about local files, "waiting for
approval" state, read links with password, web view with Markdown (light/dark, mobile without horizontal scrolling),
link expiry changeable afterwards (expired: 410, web view "Link expired", content is removed),
"Import from link" ("Shared with me" page, also without an account: link → your own independent project), guest role, "Allowed harnesses" policy, sign-in with a company account (OIDC) on
your own server, attached files encrypted in chunks via the server (folder or S3/MinIO; resume,
cancel, retry; flow and limits in `docs/CRYPTO.md`, operation in `server/README.md`).

Hardening (security findings): company-account sign-in via a typed code instead of clicking "Confirm" (5 attempts,
expiry 10 minutes), pending sign-ins in the server database (survive a restart), `OIDC_TRUST_UNVERIFIED_EMAIL`
only with `OIDC_ALLOWED_DOMAINS`, S3 endpoint https only (except localhost) and a validated prefix, guests cannot create links
(server and app) and links of downgraded members are suspended, wording of "Allowed harnesses" as a rule for the apps
rather than a lock.

Added later: simultaneous editing of docs, designs and whiteboards (Yjs, compacted log). Taking over emergency access also
with the full 24 words (`org.restoreRecoveryWords`, typing help as with the parts). Opening read links directly in the
app: web view "Open in Alraune" → `alraune://link/<https|http>/<server>[/path]/l/<id>#<key>` →
"Shared with me" with the address prefilled; it is only imported with "Import" (`src/main/app-link.ts`).
The scheme is only registered in the package (electron-builder `protocols`), never at runtime – development and
test instances do not redirect the installed app's links. "Cancel" during company-account sign-in also ends the process
on the server (`POST /v1/auth/oidc/cancel`). Tool images are deleted with the project. Transfers in the UI (`src/renderer/src/components/sync/Transfers.tsx`, logic in
`src/shared/transfers.ts`): one row per file on the message with its state (waiting, uploading/downloading x %, being
verified, uploaded/fetched, cancelled, failed with a reason in plain language) and cancel/retry; files from elsewhere
not yet fetched appear as a "being fetched" placeholder – the other device's paths no longer appear as a
tile. Overview under Settings → Storage & keys → Transfers (plus those finished in the last ten
minutes). Live via the `sync.transfers` event (throttled, no polling). Subscription page: "Storage on the server"
against the tier's limit, split into projects/messages and attached files.

Alraune Cloud ready to run locally (`server/deploy/compose.cloud.yml`, start with `server/deploy/cloud-up.sh`): sync server
in hosted mode, Postgres, MinIO (S3), Mailpit, Caddy with TLS. Account pages on the web under `/konto`: sign in via email link
or passkey, view/change subscription (billing routes, mock), invoices,
organization and seats, manage passkeys, export server data as ZIP (ciphertext), delete account (with a grace period, default 14 days,
`ACCOUNT_DELETE_GRACE_DAYS`, 0 = immediately: scheduling locks the account for the app – clear message with date, no
endless syncing –, "Undo deletion" on the account pages, the cleanup run deletes permanently; emails on
scheduling, undoing and deletion; handover required for organizations/spaces with other members; a
running subscription must first be cancelled at the end of the period). The app opens the pages via a
one-time link (`POST /v1/web/auth/handoff`); test instances (`LEITSTAND_TEST=1`) never open a browser but
write the address to the log or to `LEITSTAND_OPEN_LOG` (`src/main/external.ts`). Operation in `server/README.md`.

Design files: images, fonts and other files of designs are included in collaborative editing – end-to-end
encrypted via the attachments' blob path, only references in the Yjs content, identical content only once, a placeholder on the board
until it arrives, transfers in the overview (CRYPTO.md "Design files"). Local editing now also carries
the files into the new version (before, they were lost on the next save).

Read links with docs and designs: when creating, choose "Whole project" (threads, docs, designs), a thread, a doc
or a design (`share.linkTargets`, picker `LinkTarget.tsx`; only the creating device remembers the target). The
snapshot carries docs as Markdown and designs as a manifest excerpt + board HTML (`src/main/sync/link-content.ts`);
the boards' own images embedded up to limits, otherwise placeholders (limits in `docs/CRYPTO.md`). Web view: docs
as Markdown, designs like in the app (see below), boards only in an `<iframe sandbox>` without same origin
(`server/web/board-frame.js`). "Import from link" also creates docs (version from "link",
history entry "Imported from link – external content") and designs (source "Link", version from "link").

Read link for a single artifact or doc directly from its header: the "Link" button (in the artifact also the title menu
"Copy read link …") opens a small dialog (`components/share/ArtifactLink.tsx`): expiry, optional password,
"Link follows the latest version" (off by default), "Create and copy link"; below it this device's links for this
piece (copy, update, change expiry, delete). Only for those allowed to create links (`canCreateLinks`) and not restricted by
"Permissions per artifact". From "No project" the link attaches to the piece's own envelope (no more
moving; see "Sharing individual pieces" below). Target `{ kind: 'artifact', id }`: designs result in
`scope: 'design'` as before, all other kinds in `scope: 'artifact'` (`src/main/sync/link-artifact.ts`): HTML page without
design.json (own stylesheets and images embedded; scripts depending on the option, see below), Markdown, PDF, image (png/jpg/gif/webp/avif/svg),
text file (csv, json, txt, code …). The dialog rejects other files (e.g. .docx) and linked addresses with a reason.
Web view: page in an isolated frame (with or without scripts, see below), Markdown like docs, text as `<pre>`, image as `data:`, PDF in a
`blob:` frame with the browser's viewer plus "Download" (browsers without an embedded viewer, e.g. Android).
"Import from link" only for Markdown (becomes a doc); pages, PDFs and images remain view-only.
"Run scripts" (option per link, on by default, in the artifact's read link dialog and in the share dialog): pages without
live runtime and design boards run in the link just as in the app – a calculator calculates, switches switch. They run
in a frame with only `allow-scripts` and their own CSP, libraries and network over https like in the app (details and threat model in CRYPTO.md, "Pages
and boards with scripts in a read link"); the web view says "Interactive as in the app" (behind "Info"). Server capability
`link-scripts`. Option off: as before, without scripts.
Since 23.12.2026 a shared design looks like in the app (`server/web/design-view.js`): canvas with all boards at their
position plus notes, shapes and connectors, a picker for further canvases, zoom and pan, slides with thumbnails,
whiteboard, "Play" in full screen with links between boards; a single board that fills the window and HTML pages take the
whole window. State, expiry, encryption notice and import are behind "Info". Layout and geometry come from the app's
own code (`src/shared/whiteboard.ts`, `src/shared/api/hub.ts`; both are part of the server's Docker build). Notes on the canvas are
therefore part of the link. With "Run scripts", pages and boards without scripts of their own also go into the link unchanged with their
files – only that frame may load web fonts and images over the network. Links created before need "Update" once.
Test: `tests/link-design-view-e2e.test.ts`.
Since 22.12.2026 (server capability `link-files`): with "Run scripts" the link also carries the files of the page's
version folder – own modules, stylesheets, images, fonts, textures, 3D models, JSON, WebAssembly, audio, video – and the
page/boards stay exactly as in the app (nothing inlined or cut). The frame (`server/web/frame-vfs.js`, bundled into
`web/dist/frame.html`) turns every file into a `blob:` address, rewrites relative references in the HTML, CSS, modules
and import maps, and installs a small shim first that redirects relative URLs at runtime (fetch, XHR, `src`/`href`
setters, `setAttribute`, Audio, Worker, FontFace) – so three.js loaders, local libraries via import map and
`new URL(…, import.meta.url)` work unchanged. Limits: 24 MB per file, 30 MB together (`src/main/sync/link-files.ts`),
the rest counts as "files too large for the link"; the server accepts link bodies up to `MAX_LINK_BYTES` (64 MB).
Older servers: the app falls back to inlining as before.
Since 22.12.2026 the large limits apply to every read link on such servers, with or without scripts: snapshot up to
45 MB of JSON (`LINK_FILES_SNAPSHOT_MAX_BYTES`, was 3 MB), embedded images 24 MB each and 30 MB together (was 256 KB /
1 MB), PDFs, images and text files up to 24 MB (was 2.2 MB), captured pages up to 45 MB.
Live pages and script pages without the option: the link contains the fully rendered state without scripts, with the notice "State as of …". Pages with
live runtime (`alraune.json`, data from connectors) are delivered by the open preview via the bridge (`postMessage`,
`runtime/page-snapshot.ts`, the page stays without same-origin) – the dialog warns that this sends connector data
outside; without an open preview the structure without scripts. Script pages without live runtime (only with the option off) are rendered invisibly by the app
(`sync/links-render.ts`, like the thumbnails). "Link follows the latest version": the creating device itself uploads a new
version of the artifact or doc under the same address, only if the content has changed (checksum
without timestamps); live pages only while their preview is open, at most every 15 minutes. Older servers without the
`artifact-links` capability (`/v1/info`): the app does not create such a link and says the server is too old; older
apps reject such a link on import with "Unknown format".

Permissions per artifact: separate section below.

Open (cloud): domain and operation (DNS, real SMTP, S3 with TLS, backups, Stripe account), legal texts,
export over 4 GiB (ZIP64), backup retention period (determines when a deleted account is also gone from there).

Open (sharing): restricting read access to individual artifacts within a project (cryptographically impossible, see below); removed member: the notice does not show who removed them; design files deleted during sync remain as blobs on the server; an open board only reloads an arrived image the next time it is opened. Links: attachments are
not included; images in designs only up to the limits (placeholders above that), images in docs not at all; pages and boards
with scripts run in the link like in the app (with libraries and network over https), live pages only as a snapshot; files over 2.2 MB (PDF, images)
cannot be shared as a read link, live pages only follow while the preview is open; "Open in Alraune" only works with the installed, packaged app (without it
nothing happens on click – then copy the address); imported threads do not carry a harness session.

## Permissions per artifact

In shared projects, the header of a doc (docs view) and of a design or whiteboard (artifact page) shows
**Permissions**. Owners and admins set there, per member or for "Everyone with write access": **As in the project**,
**Comment only** or **Read only**. Owners and admins themselves cannot be restricted; anyone who only reads in the project
anyway needs nothing. Restricted members see "Read only"/"Comment only" in the editor, the editor is write-protected,
and saving (also by an agent) is rejected.

To be honest: only **editing** is restricted – the server does not accept changes to that artifact. Every member of the project can still
**read** it, because everyone has the same key. Anyone who should only see one specific artifact
(e.g. a guest) gets a read link or a separate project containing only that artifact. The dialog
says so. "Comment only" allows comments, replies and resolving (pins in designs, comments in docs),
"Read only" not even that. Technology and limits: [CRYPTO.md](CRYPTO.md) "Permissions per artifact".

## Comments

Comments on docs (quote), designs (pins on boards), whiteboards (pins on the canvas) and simple pages
(pins on HTML pages, Markdown and PDFs), along with replies and resolved status, are included in synced projects – to your own devices (including "Storage only") and in shared projects to all members. Other people's
comments show their email, your own show "You". Only the author can edit; the author and owners/admins can delete (with
confirmation, for everyone). What others comment does not go to your own harness – only your own comments are sent to the thread or project chat
as before; `design_comments` marks others' comments with "from member …".
Members with the "Comment" role (or guest) in the project can comment on every doc/design but edit none;
readers cannot comment. Technology: [CRYPTO.md](CRYPTO.md) "Comments on docs and designs".

**Whiteboards** have the same comment tool as the design editor (key C, click on a spot or an
element): the pin sits at that spot on the canvas; on an element it remembers the element's ID and text (for the
harness) and the position relative to the element. If someone then moves or resizes the element – also on another
device – the pin moves along (same relative position); the comment itself does not change. If the
element is deleted, the pin stays dimmed at the last seen position (after a restart: the position when it was placed). Pins
on empty space and older pins without an offset stay where they are. On designs, pins are attached to the board: they move with
the board and keep their distance from the top left corner when the board is resized (HTML reflows, it doesn't scale);
the pin does not track individual elements in the board (`data-ls-id`). Data storage, sync and permissions
("Comment only"/"Read only" on the whiteboard) as with design pins.

**Simple pages (HTML, Markdown, PDF) are now synced themselves – and with them their pins.** Before, sync only covered
docs and designs (`listLocal`); a Markdown file, a single HTML page or a PDF did not exist on the other side,
so their pins would only have been parked and never arrived. Because Markdown and HTML are text and PDFs are single files,
this was doable with reasonable effort: the same identifier as a design (`design:<artifact-id>`, i.e. the same
permission mark and the same server path, no server change), as Yjs text (Markdown, HTML; merged character by
character) or as an encrypted file reference like design files (PDF). On the receiving side the
artifact is created as a new version; pins wait until it is there. Permissions per artifact ("Permissions" in the page header) apply here too.
Limits: HTML pages are synced without side files (only the page itself); pages over 2 MB and PDFs over the file limit
stay on the device; PDFs only from your own storage (version folder), file names following the path rules of
design files; images and other files are still not synced. A page never overwrites an artifact of a different kind
or format with the same ID.

## Images from tool results

Images from tool results (e.g. an MCP server's screenshot) are stored as files under
`<data folder>/tool-images/<project>/<thread>/` and are attached to the transcript as result files (`result_files`). Like all
result files they stay on this machine: only the text is shared, and the notice about local files counts them.
The chat shows them as an image preview; Alraune scales PNG and JPEG itself, without Quick Look.
When a project is deleted, the images of its threads go with it (including those of a thread moved in that
are still in the old project's folder); threads themselves cannot be deleted individually.

Image formats of the harnesses (checked against the locally installed versions): Claude Code and Grok with
`streaming-messages-json` deliver Messages blocks `{type:'image', source:{type:'base64',…}}`; Codex 0.178
(`exec --json`, `mcp_tool_call`) passes the MCP blocks `{type:'image', data, mimeType}` through in `result.content`;
OpenCode 1.19 turns them into file attachments `{type:'file', mime, url:'data:…;base64,…'}` (including resources with an image blob);
Grok `streaming-json` delivers ACP content `{type:'content', content:{type:'image', data, mimeType}}`. Gemini CLI 0.74
only outputs the display text in `stream-json` (`[Image: image/png]`) – no images arrive from there.

## An organization's emergency access

1. Owner: Settings → Organization → Emergency access → set up, distribute 24 words or 3 parts (2 suffice).
   The emergency identity is signed with the owner's key in the process.
2. Other admin devices only accept it if they trust the owner (safety code compared or org key
   received from them). Otherwise a notice appears there, and the emergency identity gets no keys from that device.
3. Owner gone: an admin enters 2 parts or the 24 words ("Restore access"). After that their account again has the
   keys of all spaces in which the emergency identity is a member, the projects are synced, and waiting
   members get their keys from their device. The server only sees sealed keys.


The cryptography has **not yet been externally audited**.

## Usability: what was noticed while clicking through and what changed

- Syncing many entries (first receipt of a large shared project, first upload): a small circle on the
  project row in the sidebar with the tooltip "Syncing – 1,200 of 3,000 entries" or "Uploading – …",
  plus a row under Settings → Storage & keys → Sync. Only above 200 entries or when a
  pass takes longer than 2 s, at most four updates per second (event `sync.progress` with content, no
  polling), a small sync reports nothing at all (`src/main/sync/progress.ts`). Total count when fetching from the server
  (`count=1`); "Storage only" does not know it while reading, so it shows "… entries imported". If the history of a
  newly imported project already came via the feed, the reload silently cross-checks it instead of starting a second run at zero.
  Measurement (300 threads, 20,003 messages, four runs alternating old/new, SQLite): no measurable
  difference, the spread between runs is larger (receipt old 10.4–13.2 s, new 5.6–12.2 s).
- S3 form ("Storage only"): connection errors now appear below the form and stay there (before, a
  toast covered the fields and disappeared after seconds); the texts use the form's wording ("Address",
  "Access key ID" instead of "Endpoint", "Key ID") and no longer have a contradictory preamble ("… cannot
  write: storage unreachable"). Raw file system messages when connecting a folder only go to the log.

- Invitation before accepting: the organization's name is encrypted; the row is called "Invitation from …" and says
  that the name appears after accepting. After accepting, "No access yet" explains with whom the
  safety code should be compared.
- "Code matches" on the admin side gives waiting members their keys immediately (before, only at the next maintenance run,
  up to a minute).
- Share dialog of an organization project: members of the organization are only visible there (managed under
  Settings → Organization); the emergency identity does not appear as a person.
- Share dialog, section "Who has access" (right below the status, `components/share/Access.tsx`): "Only invited
  people", "Everyone in "Organization"" or "Team "…"" of every organization you manage. "Everyone in …" moves the
  project into the organization's or team's space (`org.moveProject`); before the switch it states who will have access
  afterwards and who loses it. Replaces the former section "Organization → Move to" at the end of the dialog. From a
  thread or artifact this applies to the whole project – or, with "Only this piece", only to this piece (next point).
- Sharing individual pieces (plan "multiple organizations", stage 1b): artifacts, docs and chats in "No project" are shared by the
  dialog directly, without asking to move them – with people (safety code, roles as for projects), with an
  organization or a team, and via read link. For artifacts and docs inside a project, the choice "Whole
  project" / "Only this piece" appears at the top; if the project is already shared, "Only this piece" is disabled and the dialog says why.
  Technology: each piece gets its own invisible envelope with its own key (CRYPTO.md "Individual pieces"). The
  piece stays visible in its place; for recipients it appears under "Shared with me" (with its kind: artifact, doc,
  chat; clicking opens the piece) and under "No project". Removing a person rotates the key as for
  projects. If you open the dialog and close it without sharing, everything stays as it was. Sharing and "Copy read link …" are
  also available in the library's context menu (artifacts and docs) and in the "···" of the content panel next to the thread (there the
  shared menu `components/hub/artifactMenu.tsx`, the same entries as in the artifact page's title menu).
  "Only this piece" is also disabled while the project is running on another device.
  For agents, a piece you shared individually stays where it is shown: threads of the original project (or chats in
  "No project") see it in `artifact_list` and continue it with `artifact_update` instead of creating a new one
  (`belongsTo` in `sync/pieces.ts`). Artifacts and docs in an individually shared chat live in its wrapper and are shown
  where the chat is shown; agents outside that chat only see artifacts the chat itself created on this device. Exports go to
  the "Exporte" folder of the project where the piece is shown.
  Agents don't see pieces shared by others by themselves (foreign content must not enter their context unasked); in the
  interface they still appear under "No project". If you give others write access to your own piece, agents do read their
  changes to it. Locally, a wrapper is only certain to be yours if it was created on this
  device or came from your private space. Limitation: agents therefore also miss your own pieces on another device of yours
  that only fetched them after sharing, and pieces that were already synced before this ownership was recorded (migration
  `sync-6-share-pieces-trusted`).
- Imported links with an already existing project name are called "… (copy)".
- Shared projects show a small, muted icon in "Projects", "Pinned" and "Recent" (people;
  a building for organization projects) with the tooltip "Shared with …" (two to three addresses, then "and N more"),
  "Shared by …" or "Organization "…"". The source is a single `share.badges` call for all rows
  (`src/main/sync/share-badges.ts`): spaces refreshed at most every 30 s, members per space cached until
  the member count or key version changes (at most 5 min); your own sharing changes clear the cache. Without an
  account, with "Local only" or offline: no icons. Open: changes by other people only appear after the next
  space fetch (up to 30 s after the next list reload).
- Removed from a shared project or an organization: the local copy stays. At the top of the project a calm notice says
  "No longer shared – your copy stays on this device but is no longer synced." This is detected during
  sync (space missing from `/v1/spaces`, or 404 when sending and the space is really gone afterwards); the marker
  is stored in the setting `sync.lostProjects`. "Keep as my own project" hides the notice and detaches it
  from the old space (afterwards an ordinary local project). Anyone who is re-added syncs automatically
  again, and the notice disappears. Anyone who leaves on their own gets no notice.
- The project chat only reloads when it is affected (new message or `chat.changed` from sync or from
  fetched attachments), no longer on every `project.updated` (e.g. every design version). Measured: 20 design
  saves → before 20 `chat.list`, now 0.
- Board editor: when the board reloads after merging or after someone else's version, the selection (including
  multi-selection) is kept as long as the elements still exist (stored identifier, otherwise path or unique text).
  While text is being typed on the board, nothing is reloaded; the other state arrives after typing.
