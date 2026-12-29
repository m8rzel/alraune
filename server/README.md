# Alraune Sync – self-hosting in five minutes

The sync server keeps projects, threads and chats in sync between your Alraune devices and enables
shared spaces. Everything is **encrypted in the app** before it leaves your computer. The server
only stores sealed envelopes and cannot open them.

License: AGPL-3.0 (see `LICENSE`). The shared protocol package `packages/protocol` is licensed under Apache 2.0.

> **Not externally audited yet.** Neither the server nor the encryption has been reviewed by third parties
> so far. Use it deliberately and keep backups.

## 1. Start (SQLite, no other services)

Requirements: Docker with `docker compose` (version 2.24 or newer) and `git`.

```sh
git clone https://github.com/m8rzel/alraune.git
cd alraune/server
```

Settings go into a file **`server/.env`** (next to `docker-compose.yml`). Compose reads it automatically on every
command and passes all lines on to the sync service (`env_file`) – so they also apply after restarts and updates. Only putting variables
in front of the command (`MAIL_MODE=log docker compose up -d`) is not enough: on the next `docker compose up -d` without them, sending mail
is off or the server silently falls back to SQLite. `.env` is excluded via `.gitignore`.

```sh
cat > .env <<EOF
# Sending mail (see section 3); for trying it out on your own: MAIL_MODE=log
MAIL_MODE=smtp
SMTP_URL=smtp://user:pass@mail.example.org:587
MAIL_FROM=Alraune <alraune@example.org>
# fixed value so pending sign-in codes survive a restart
AUTH_PEPPER=$(openssl rand -hex 32)
# port on this machine (127.0.0.1 only); default 8787
SYNC_PORT=8787
EOF
chmod 600 .env
docker compose up -d --build
curl http://127.0.0.1:8787/v1/info
# {"name":"Alraune Sync","protocol":1,"protocolMin":1,"minApp":null,"hosted":false,"auth":["email"]}
curl http://127.0.0.1:8787/readyz
# {"status":"ok","checks":{"database":"ok","storage":"ok"}}
```

With a fast connection the first build takes about a minute (the Node base image and npm packages are downloaded). In `.env`, put a value
containing `$` (for example in the SMTP password) in single quotes, and URL-encode special characters in `SMTP_URL`.

To try it out on your own machine, set `MAIL_MODE=log` (the code ends up in the log – only for yourself):

```sh
docker compose up -d
docker compose logs sync | grep 'Sign-in code for'
```

The first log line shows whether the settings took effect: `docker compose logs sync | grep Storage` →
`Storage: SQLite (/data/alraune.db), mail: smtp, hosted: false`.

The port is only bound to `127.0.0.1`. For access from other devices, put a reverse proxy with TLS in front
(e.g. nginx or Caddy) that passes `/v1/live` through as a WebSocket. Then set **`TRUST_PROXY=1`**
(one proxy hop) so rate limits see the real address from `X-Forwarded-For`. Alternatively specify the
proxy's addresses, e.g. `TRUST_PROXY=172.17.0.1` or `TRUST_PROXY=10.0.0.0/8,127.0.0.1`
(each as a line in `.env`, then `docker compose up -d`).
`TRUST_PROXY=true` is rejected (the server does not start): it would let any client spoof its address.
A hop count trusts the direct peer – the server must then only be reachable through the proxy
(as with the port binding to `127.0.0.1` above).

With Caddy, for example, this `Caddyfile` is enough (it obtains the certificate itself and passes WebSockets through):

```
sync.example.org {
	reverse_proxy 127.0.0.1:8787
}
```

With nginx, `/v1/live` needs the WebSocket headers (`proxy_http_version 1.1`, `Upgrade`, `Connection "upgrade"`)
and `client_max_body_size` at least as large as `BODY_LIMIT` (16 MB) – that also covers the parts of large files
(`BLOB_PART_MAX_BYTES`, 8 MB).

## 2. Enter it in Alraune

Settings → Sharing → Server address: `https://sync.example.org` (locally: `http://127.0.0.1:8787` or the `SYNC_PORT` from `.env`).
Sign in with your email address; you receive an eight-digit code.

## 3. Sign-in codes: mail mode

| `MAIL_MODE` | Behavior |
|---|---|
| `smtp` | Sent via `SMTP_URL`, e.g. `smtp://user:pass@mail.example.org:587` or a local mail catcher such as Mailpit (`smtp://mailpit:1025`). Sender: `MAIL_FROM`. Default when `SMTP_URL` is set. |
| `log` | The code is written to the server log: `docker compose logs sync \| grep 'Sign-in code for'`. Good for development or for yourself alone, **not** for several people. With `HOSTED=true` the server refuses to start. |
| `off` | Nothing is sent, signing in is not possible. |

Without `MAIL_MODE` and without `SMTP_URL`: with `NODE_ENV=production` (as in the Docker image) or `HOSTED=true`, sending mail
is **off** – the server prints a clear warning at startup. Otherwise (locally with `npm run dev`) `log` applies.

**Who may sign in?** `ALLOWED_EMAILS` restricts sign-in to individual addresses and/or whole domains,
comma-separated: `ALLOWED_EMAILS=anna@example.org,@company.com`. Empty = everyone. Addresses that are not allowed get
the same response as allowed ones (so nobody can find out who is allowed), but nothing is sent.
Existing sessions stay valid if an address is later removed from the list.

**Caution with open sign-up:** when self-hosting there is no storage limit by default (`QUOTA_BYTES`,
`BLOB_MAX_BYTES`). If the server is publicly reachable and `ALLOWED_EMAILS` is empty, anyone with an email address can
create an account and fill up the storage – in that case set `ALLOWED_EMAILS` or `QUOTA_BYTES`. The server warns at
startup if both are missing and sign-in codes are sent by mail.

Codes are valid for 15 minutes; after 5 failed attempts the code is used up. Only a hash is stored.
Set `AUTH_PEPPER` to a fixed random value (`openssl rand -hex 32`), otherwise pending codes expire on restart.

## 4. Postgres instead of SQLite

SQLite is enough for one person or a small team. For more, append these lines to `.env` – ideally
right at the first start. Switching later does **not** carry over any data from SQLite; accounts and devices then
sign in again.

```sh
cat >> .env <<EOF
COMPOSE_PROFILES=postgres
POSTGRES_PASSWORD=$(openssl rand -hex 24)
DATABASE_URL=postgres://alraune:\${POSTGRES_PASSWORD}@postgres:5432/alraune
EOF
docker compose up -d --build
docker compose logs sync | grep Storage   # → Storage: Postgres, …
```

`COMPOSE_PROFILES=postgres` starts the Postgres service with every `docker compose` command (instead of passing
`--profile postgres` every time); Compose substitutes `${POSTGRES_PASSWORD}` when reading `.env`. The password is only stored in
`.env`: if it is lost, the server can no longer reach the database (`Startup failed: … password …`
in the log) – so back it up too. There is no default password: without `POSTGRES_PASSWORD` the
Postgres image refuses to initialize. The sync service waits until Postgres is ready.

Postgres is additionally reachable at `127.0.0.1:55439` (for tests, see Development). If you do not want that in production,
create a `docker-compose.override.yml` next to `docker-compose.yml` – Compose reads it automatically, and
`git pull` does not interfere with it:

```yaml
services:
  postgres:
    ports: !reset []
```

The server creates the schema itself at startup (migrations are append-only).

## 5. Backup

- **SQLite:** volume `sync-data`, file `/data/alraune.db`. Back up while running:

  ```sh
  docker compose exec sync rm -f /data/backup.db
  docker compose exec sync node -e "new (require('node:sqlite').DatabaseSync)('/data/alraune.db').exec(\"VACUUM INTO '/data/backup.db'\")"
  docker compose cp sync:/data/backup.db ~/alraune-backup-$(date +%F).db
  docker compose exec sync rm /data/backup.db
  ```

  (`VACUUM INTO` aborts if the target file already exists – hence the `rm -f` beforehand.)
- **Postgres:** `docker compose exec postgres pg_dump -U alraune alraune > ~/alraune-backup-$(date +%F).sql`
- **Attachments:** with directory storage they live in the same volume under `/data/blobs` (back them up too, e.g.
  `docker compose cp sync:/data/blobs ~/alraune-blobs-$(date +%F)`); with S3 the storage service handles backups (versioning
  or replication of the bucket). Database and blobs belong together: a database without the blobs shows attachments as
  unavailable, blobs without a database cannot be assigned.
- **Always include:** `.env` (pepper, Postgres password).

Store backups outside the repository (above: home directory) so they end up neither in `git status` nor in the
build context.

The backup only contains encrypted content. Without the people's 24 recovery words it is
unreadable – including for you as the operator.

## 6. Updating

```sh
cd alraune/server
# back up first (section 5)
git pull
docker compose up -d --build
docker compose logs sync | grep Storage
curl http://127.0.0.1:8787/v1/info
```

Outdated apps: with `MIN_APP_VERSION=x.y.z` the server rejects apps below this version with **426** (`code: "upgrade"`);
the app shows "Please update the app – the server requires at least version …". Without the variable every app is
accepted as long as the protocol matches (see "Operations: health, versions, logs, abuse protection").

Data lives in the volumes (`sync-data`, `pg-data`) and is kept; the server applies new migrations itself at
startup. Settings keep coming from `.env`. **Never** run `docker compose down -v` – `-v` deletes
the volumes and with them all data. `docker image prune` cleans up old image layers.

## What the server sees – and what it does not

**It sees:** accounts (email addresses), public keys of people and devices, device names,
who is a member of which space and with which role (including the signed grant), organizations with their
members, roles, invitations and policies, timestamps, sizes of entries, links and attached files (including part count and which project they belong to), IP addresses
of requests (only in memory for rate limits, not in the database).

**It does not see:** the content of projects, threads, chats and artifacts, **not even titles** – metadata
is encrypted just like the content, as are the names of spaces, teams and organizations, link snapshots, and the names, contents and keys of attached files. Space and object keys are only stored sealed.

Logs contain no tokens, codes or content (exception: `MAIL_MODE=log` deliberately writes the sign-in code).

**Sync progress:** with `count=1`, `GET /v1/feed` and `GET /v1/objects/:id/log` additionally return `total` –
how many entries are pending after `after` (only counted if there is more than one page; a `COUNT` over the log of the
account or object). The app only asks for this on the first page of a sync and shows "1,200 of 3,000
entries" from it. Older servers omit `total`; the app then only shows the entries received so far.

**Concurrent editing (docs, designs):** changes arrive as sealed Yjs entries with the ID prefix
`yjs-` in the project's log. From the prefix the server can tell that they are changes to a doc/design.
`POST /v1/objects/:id/compact { entry, remove, keyVersion }` (same permissions as appending, quota applies) appends a
snapshot and deletes the listed entries – only those with `yjs-`, at most 5000 per call. Newer apps
add an artifact tag (`yjs-a…`, section "Per-artifact permissions"): from it the server can tell which entries belong to the
same doc/design (not to which one). The server never deletes ordinary
records. Older app versions ignore `yjs-` entries; older servers without this route
do not compact (the app still syncs, the log just keeps growing).

## Sessions and devices

- After signing in with a code, a session is valid for **15 minutes** until the device registers. After that it is bound to the
  device and valid for **180 days** from registration; then the device signs in again.
- Binding only works via `POST /v1/devices { certificate, proof }`: `proof` is the device key's signature over the
  token of exactly this request (`deviceBindProof`). Without valid proof: 403. A device that is already known signs
  back in after a new sign-in with the same certificate and fresh proof (200). The `X-Device` header never
  binds – with an unbound session it is ignored, with a bound one a different ID leads to 403.
- When a device is removed (`DELETE /v1/devices/:id`), its sessions **and all sessions it issued** end immediately
  (e.g. for a device paired through it) – including open live connections.
- Signing out: `DELETE /v1/auth/session` ends your own session.
- Live connections (`/v1/live`) must authenticate within 10 s; at most 50 unauthenticated connections per IP may be open
  at the same time; after 30 failed attempts in 10 minutes the address is temporarily rejected.

## Sharing with people (phase 2)

Contract: `packages/protocol/src/wire-share.ts`. A project is shared by the app creating a `shared` space
(`meta` = sealed name) and moving the project there (`POST /v1/objects/:id/move`).

- **Finding people:** `GET /v1/accounts/lookup?email=…` – only accounts with a stored identity, rate-limited
  (30 per 15 minutes per account and per address). You compare the safety code outside the app.
- **Grants are signed:** `POST /v1/spaces/:space/members` accepts a `MemberGrant` signed with the identity
  of the signed-in account for exactly this space (`signGrant` in `packages/protocol/src/share.ts`).
  The server checks the signature, so it cannot slip in foreign spaces.
- **Roles:** viewer/commenter read, editor writes to the log and creates links, admin manages members and
  keys, owner everything. Nobody grants a role above their own; the last owner stays. Private spaces
  cannot be shared.
- **Removing and leaving:** afterwards the space is marked `rotationDue` until an owner/admin device rotates the
  key (`POST /v1/spaces/:space/rotate`, version + 1, grants for **all** remaining members and a new
  content key per object – otherwise 409). The removed member does not get the new version and no longer sees anything
  through the feed; their links to objects in the space end immediately.
- **Key versions:** log entries carry `keyVersion`; `GET /v1/objects/:id/keys` returns all content keys.
  When appending, `keyVersion` must be the current one (otherwise 409); if it is missing (phase 1 clients), the current one applies.
- **Moving** only by owner/admin of both spaces, with the current version of the target space. Objects with
  entries under older keys (before a key rotation) cannot be moved (409).

## Per-artifact permissions (doc, design, whiteboard)

Within a shared project, **editing** individual docs, designs and whiteboards can be restricted for a
member (or for everyone with write access, `account: "*"`) to "read only" or "comment only".
Contract: `packages/protocol/src/wire-share.ts` (section "Per-artifact permissions"), code: `src/rights.ts`, table
`object_rights` (migration 10, SQLite and Postgres).

- Yjs IDs carry an **artifact tag**: `yjs-a` + 22-character tag + 22-character hash. The tag is
  BLAKE2b-128 over the object ID and doc ID (random, ~71 bits) – the server sees which entries belong to the same
  artifact, not to which one.
- `GET /v1/objects/:id/rights` (members; those who do not manage only see their own and `*`),
  `PUT /v1/objects/:id/rights { tag, account, role: "viewer" | "commenter" | null }` (owner/admin only; owner/admin
  themselves cannot be restricted; at most 2000 restrictions per project). Live event `spaces`/`rights`.
- When appending (`POST …/log`) and compacting (`POST …/compact`) the server responds with **403** if an ID carries the
  tag of an artifact the account is restricted on – or is a Yjs ID without a tag while the
  account is restricted anywhere in the project. The whole batch is then rejected.
- Removing a member deletes their restrictions.
- **Reading** cannot be restricted this way (all members have the project's content key). For that there is
  only a separate space (separate project) or a read-only link.
- Older apps send Yjs entries without a tag: for unrestricted members this keeps working, restricted ones
  get 403 until they update.

## Links (read-only)

A link is a sealed snapshot: `https://<server>/l/<id>#<key>`. The key is only in the
fragment and never reaches the server. `GET /v1/links/:id/body` and the web view `/l/:id` work without signing in
(fetching is rate-limited: 120 per 10 minutes per address, 600 per 10 minutes per link across all addresses; after 30 requests
for unknown link IDs an address is blocked for the rest of the 10 minutes). An expired link responds with **410** (`code: "expired"`),
a deleted or unknown one with 404; the web view accordingly shows "Link expired" or "Link not found".

**Expiry:** set on creation (`expiresAt`) and changeable later (`PUT /v1/links/:id { expiresAt }` – extend,
shorten or `null` for no expiry; a link that has already expired can no longer be extended or updated,
410). The regular cleanup removes the sealed content immediately on expiry; the empty row stays for 30 days as a
tombstone (so "expired" stays distinguishable from "deleted") and is then deleted. Expired links do not count
against the plan's link limit.

The web view (`web/link.html`, `web/link.css`, `web/link.js`, `web/i18n.js` and `web/markdown.js` → `web/dist/link.js` via
`npm run build`) decrypts with libsodium in the browser and only inserts content via `createElement`/`textContent` –
Markdown (headings, lists, tables, code, quotes, links only `http(s)`/`mailto`) is parsed as a tree, raw HTML
stays text, images are not loaded but shown as a reference. Docs appear as Markdown, designs as tiles
with the board names; a click shows the board scaled down in `<iframe sandbox="" srcdoc>` (`web/board-frame.js`: no
scripts, own origin, nothing is loaded). At the bottom it offers "Import into Alraune":
"Open in Alraune" (`alraune://link/…`, `web/app-link.js`; the app only pre-fills the address) or copy the address and
paste it in the app. `/l/*` uses a strict CSP
(`default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data:;
frame-src blob:; object-src blob:; …` – PDF frames only from blob:; the boards, which inherit the CSP, need inline styles and `data:` images; scripts stay strict)
and `Referrer-Policy: no-referrer`. A snapshot with docs and designs stays below 4 MB (app limit 3,000,000
bytes of JSON); if you set `MAX_ENTRY_BYTES` lower, large links are rejected with 413. Links with "run scripts"
also carry the page's own files (modules, stylesheets, images, fonts, textures, 3D models, JSON – feature `link-files`)
so the page runs exactly as in the app; their body may grow up to `MAX_LINK_BYTES` (64 MB). Only
members with write access create links; when their membership ends, the link ends.

**Language:** the web pages (link view and account pages) are in English by default and switch to German when the
browser language starts with `de` (`web/i18n.js`, a small dictionary keyed by the English text). Pages rendered by the
server itself (OIDC sign-in, billing return and test payment pages) are English only.

## Organizations (phase 4)

An organization has its own space (`org`) for shared projects and any number of teams (`team` spaces).
Names are sealed; the server knows email addresses, roles (owner/admin/member) and invitations.

- **Inviting:** `POST /v1/orgs/:org/invites` sends a mail like the sign-in code (`MAIL_MODE=log`: to the log).
  Invitations are valid for 7 days. After accepting, the member waits for keys until an admin device gives them
  the space keys via a grant.
- **Removing/leaving:** takes the account out of the organization **and all its spaces**; these are then marked
  `rotationDue`.
- **Teams** only accept members of the organization (otherwise 403); a team with projects cannot be deleted.
- **Policies** (`PATCH /v1/orgs/:org`): `allowLinks: false` → no links to the organization's projects (existing ones
  become unreachable immediately); `allowExternalSharing: false` (default) → nobody from outside in the org space, and projects
  do not leave the organization. `requireSafetyCode` is enforced by the app.
- **Emergency access:** `PUT /v1/orgs/:org/recovery` (owner) stores a dedicated identity of the organization as the
  pseudo-account `org-recovery:<org>` without email, together with a signature (`endorsement`) by the owner's own identity – without
  a valid signature 400/403. It can only become a member of spaces of this organization; a replaced identity loses
  its memberships (key rotation due). Taking over (owner/admin, with a signature of the emergency identity, at most
  5 minutes old): `POST /v1/orgs/:org/recovery/keys` returns the sealed grants to the emergency identity,
  `POST /v1/orgs/:org/recovery/claim` adds your own account to the organization's spaces with self-signed grants.
  Migration 8 adds `orgs.recovery_endorsement`.

**Plan limits** (hosted service) hook in via `AppDeps.limits`: `check(account, 'shareMembers' | 'links' |
'orgs' | 'seats', spaceOrOrg)` throws `limitReached()` when exceeded (HTTP 402, `code: 'limit'`). Without the hook
there are no limits.

## Operations: health, versions, logs, abuse protection

**Health.** `GET /healthz` responds `{"status":"ok"}` as long as the process is alive (no dependencies – for the
container `HEALTHCHECK`). `GET /readyz` checks the database (`SELECT 1`) and file storage (directory writable or S3 access
valid, at most 3 s each) and responds 200 or **503** with `{"status":"fail","checks":{"database":…,"storage":…}}` –
for load balancers. The result is cached for 5 s; error texts only go to the log, never into the response.

**Versions.** On every request the app sends `X-Client-Protocol` (its protocol version) and `X-Client-Version`
(app version). `/v1/info` reports `protocol` (highest) and `protocolMin` (oldest accepted protocol version) as well as
`minApp`. If the app is below that, the server responds with **426** (`code: "upgrade"`); `/v1/info` stays open so
the app can show the message. Conversely, if the server is too old (its `protocol` below the app's minimum), the
app reports that the server is older than the app. The server does not check requests without these headers (older apps, web view).
Raising the protocol version means: first roll out the server that speaks old **and** new (`protocolMin` stays), then the
app; only raise `PROTOCOL_MIN` once no old app needs to be served anymore.

**Logs.** JSON lines (pino) on stdout. Requests only appear as method, path and status – without query, with
placeholders instead of pairing and link IDs. The headers `Authorization`, `Cookie`, `X-Device` and the fields `email`, `token`,
`password`, `body` are removed; every message and every error text (including from SMTP, Postgres, S3) passes through a
sanitizer that replaces email addresses, bearer tokens, long random values and credentials in URLs (`src/log.ts`).
The only exception: `MAIL_MODE=log` deliberately writes the sign-in code including the address to the log (development only).

**Rate limits** (in memory, per process; at most 200,000 keys, beyond that expired keys are evicted first, then the oldest):

| Endpoint | Limit |
|---|---|
| Request sign-in code | 10 per 15 min per IP · 5 per 15 min per address · 20 per day per address |
| Verify code | 30 per 15 min per IP · 5 attempts per code |
| Link fetch (public) | 120 per 10 min per IP · 600 per 10 min per link · 30 unknown IDs per 10 min per IP |
| Create links | 120 per hour per account |
| Uploads | 300 new files per 10 min per account · 3000 parts per 10 min per account |
| People lookup, invitations, pairing, OIDC | see the respective sections |

Sizes: `BODY_LIMIT` per request, `MAX_ENTRY_BYTES` per field, `BLOB_MAX_BYTES` per file (default: no limit – files
are sent in parts, the server never holds more than one part in memory); when hosted, additionally the plan's `limits.fileBytes`
(size of the file itself, without the 40 bytes of encryption per part; the smallest limit among the owners of the space;
above it 402 `limit` with "… allows files up to …", and the app shows the way to Settings → Billing). Password links:
only the browser checks the password (Argon2id), the server never sees it – attempts can therefore only be slowed down via
fetching the body; the protection is the strength of the password plus the fragment key.

## Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `PORT` / `HOST` | `8787` / `0.0.0.0` | Address inside the container |
| `SYNC_PORT` | `8787` | Compose only: port on the host (bound to `127.0.0.1`) |
| `DATABASE_URL` | – | `postgres://…`; empty = SQLite |
| `SQLITE_PATH` | `/data/alraune.db` | Location of the SQLite file |
| `MAIL_MODE`, `SMTP_URL`, `MAIL_FROM` | production: `off`, otherwise `log` | see above |
| `ALLOWED_EMAILS` | – (everyone) | allowed addresses/domains, e.g. `anna@example.org,@company.com` |
| `AUTH_PEPPER` | random per start | secret for code hashes |
| `MAX_ENTRY_BYTES` | 4 MB | upper limit per encrypted field |
| `BODY_LIMIT` | 16 MB | upper limit per request |
| `MAX_LINK_BYTES` | 64 MB | upper limit for the encrypted body of a read link with the page's files (`POST`/`PUT /v1/links`); behind a proxy, allow at least this request size |
| `QUOTA_BYTES` | 0 (no limit) | storage per account: sum of entries in spaces owned by the account (including what members write there); `0` = unlimited. Above it → HTTP 413 |
| `TRUST_PROXY` | – (off) | number of proxy hops (behind nginx: `1`) or IP/CIDR list of the proxy; `true` is rejected |
| `LIVE_MAX_PENDING_PER_IP` | `50` | simultaneously open, not yet authenticated WebSockets per IP |
| `LIVE_AUTH_TIMEOUT_MS` | `10000` | deadline for a WebSocket's auth frame |
| `HOSTED` | `false` | hosted service (forbids `MAIL_MODE=log`) |
| `SERVER_NAME` | `Alraune Sync` | shown in the app |
| `LOG_LEVEL` | `info` | `debug`, `warn`, … |
| `BLOB_STORE` | `dir` | storage for large files: `dir` (`BLOB_DIR`) or `s3` (see below) |
| `BLOB_DIR` | `/data/blobs` | directory for large files with `BLOB_STORE=dir` |
| `BLOB_MAX_BYTES` | none | largest file (ciphertext) per upload in bytes; empty, `none` or `0` = no limit. The app itself has no size limit for attachments (technically at most 10,000 parts of 4 MB, a bit over 40 GB); when hosted, the plan's limit applies additionally |
| `BLOB_PART_MAX_BYTES` | 8 MB | largest part per request (the app sends 4 MB + 40 bytes) |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID`, … | – (off) | sign-in with company account, see below |
| `MIN_APP_VERSION` | – (any) | oldest accepted app version `x.y.z`; older apps get 426 `upgrade` |
| `RATE_LIMITS` | `true` | rate limits on/off (off only for tests) |
| `PUBLIC_URL` | – | public address; required for the account pages (sign-in links, passkeys) and for checkout links |
| `ACCOUNT_DELETE_GRACE_DAYS` | `14` | grace period for account deletion in whole days (0–365); `0` = delete immediately |
| `BLOB_S3_ALLOW_HTTP` | `false` | S3 over http even outside localhost – only within the same private Docker network (cloud profile with MinIO) |

## Large files: directory or S3

The app encrypts attached files from synced projects in the app and uploads them in parts (4 MB each). The
server stores the parts – in a directory (`BLOB_STORE=dir`, default, `BLOB_DIR`) or in S3-compatible
storage (AWS S3, MinIO, Ceph, Cloudflare R2, Hetzner/Scaleway Object Storage …) – and only keeps the
ID, size, part count and project membership in the database. It never sees the file's name, content or key. The server
signs the S3 requests itself (AWS Signature V4); no SDK is needed.

- **Who may do what:** as with the other project data. Every member of the space that owns the project may read;
  those who may write there may upload (owner, admin, editor); only the account that created the
  upload may send parts and complete it; that account or owner/admin may delete. Anyone removed from the space can no longer
  reach any file.
- **Quota:** files count with their announced size towards the space owner's `QUOTA_BYTES` (hosted: the plan's storage limit)
  – together with the other entries and from the start of the upload (the space is reserved).
- **Cleanup:** the server removes uploads that are not completed after 24 hours, including their parts in storage.
- **In storage** the parts are named `<prefix>/<id>_<number>`; each is ciphertext (XChaCha20-Poly1305), 40 bytes
  larger than its plaintext.

| Variable | Default | Meaning |
|---|---|---|
| `BLOB_STORE` | `dir` | `s3` enables S3 |
| `BLOB_S3_ENDPOINT` | `https://s3.<region>.amazonaws.com` | custom endpoint, `https://` only (e.g. `https://minio.company.example`); `http://` only for `localhost`, `127.0.0.1`, `[::1]` (development). No credentials, query or fragment in the URL |
| `BLOB_S3_REGION` | `us-east-1` | region for the signature (MinIO: any, usually `us-east-1`) |
| `BLOB_S3_BUCKET` | – (required) | bucket, must exist |
| `BLOB_S3_ACCESS_KEY_ID`, `BLOB_S3_SECRET_ACCESS_KEY` | – (required) | credentials; only `GetObject`, `PutObject`, `DeleteObject` permissions on the bucket |
| `BLOB_S3_SESSION_TOKEN` | – | for temporary credentials |
| `BLOB_S3_PATH_STYLE` | `true` with a custom endpoint, otherwise `false` | `https://endpoint/bucket/key` instead of `https://bucket.endpoint/key` |
| `BLOB_S3_PREFIX` | – | folder in the bucket, e.g. `alraune` or `alraune/blobs`. Allowed: `A–Z a–z 0–9 _ - .` and `/` between segments; no leading `/`, no `//`, no `.`/`..` segments, at most 200 characters |

```sh
# Example: MinIO behind TLS
BLOB_STORE=s3 BLOB_S3_ENDPOINT=https://minio.company.example BLOB_S3_BUCKET=alraune \
BLOB_S3_ACCESS_KEY_ID=… BLOB_S3_SECRET_ACCESS_KEY=…
```

Credential signatures and content travel over the connection to the storage; therefore the server rejects unencrypted
`http://` to other hosts at startup (even within the same Compose network – run MinIO with TLS there). An
invalid endpoint or prefix aborts the startup with a message.

### Running with MinIO

MinIO next to the sync service, with TLS (certificate and key under `/root/.minio/certs/` in the container, endpoint then
`https://minio:9000`) – as `docker-compose.override.yml` (Compose reads it automatically). The certificate must be issued for the name
`minio`. If it comes from your own CA, the sync service needs it: mount the CA file and
point `NODE_EXTRA_CA_CERTS` to it (see `sync` below), otherwise Node rejects the connection.

```yaml
services:
  minio:
    image: <MinIO image>   # e.g. a maintained rebuild; minio/minio on Docker Hub is no longer published
    command: server /data
    environment:
      MINIO_ROOT_USER: ${MINIO_ROOT_USER}
      MINIO_ROOT_PASSWORD: ${MINIO_ROOT_PASSWORD}
    volumes:
      - minio-data:/data
      - ./minio-certs:/root/.minio/certs:ro
    restart: unless-stopped
  sync:
    depends_on: [minio]
    environment:
      NODE_EXTRA_CA_CERTS: /certs/minio-ca.crt   # only with your own CA
    volumes:
      - ./minio-certs/CAs/minio-ca.crt:/certs/minio-ca.crt:ro
volumes:
  minio-data:
```

Add to `.env`: `MINIO_ROOT_USER`, `MINIO_ROOT_PASSWORD` (`openssl rand -hex 24`) and the `BLOB_S3_*` lines from
above. Create the bucket once (MinIO console or `mc mb`), ideally with dedicated credentials that may only do
`GetObject`, `PutObject` and `DeleteObject` on this bucket, instead of the root credentials. The startup log shows whether it
took effect: `docker compose logs sync | grep 'File storage'` → `File storage: S3 (https://minio:9000, bucket alraune, path-style)`.

Switching between directory and S3 later does not carry over existing files – copy them beforehand (key in the bucket
= file name in the directory, without the subdirectory made of the first two characters).

### Tests

The server tests check the signature against AWS's example values, the implementation against a fake S3, and the
endpoints (`test/blobs.test.ts`) with directory storage against SQLite and Postgres. Against a real service (e.g. a
throwaway MinIO) additionally: `BLOB_S3_TEST_ENDPOINT=… BLOB_S3_TEST_BUCKET=… BLOB_S3_TEST_KEY=… BLOB_S3_TEST_SECRET=… npm test`.
The app's end-to-end test (`tests/file-sync-e2e.test.ts`, requires `npm run build`) always runs with directory storage
and, with `ALRAUNE_TEST_MINIO=http://127.0.0.1:<port> ALRAUNE_TEST_MINIO_USER=… ALRAUNE_TEST_MINIO_PASSWORD=…`, additionally
against MinIO (it creates a throwaway bucket and checks that only ciphertext is stored there).

## Sign-in with company account (OpenID Connect)

Besides the email code, a team can sign in through its own identity provider (Keycloak, Authentik, Entra ID,
Google Workspace, Okta, Zitadel …). Flow: Authorization Code with PKCE (S256); the server verifies the `id_token`
itself (signature via the provider's JWKS, `iss`, `aud`/`azp`, `exp`/`nbf`/`iat`, `nonce`). As with the
email code, the account is tied to the email address – a person who previously signed in with a code ends up in the same account.

| Variable | Default | Meaning |
|---|---|---|
| `OIDC_ISSUER` | – (off) | issuer, exactly as in the discovery document, e.g. `https://id.company.com/realms/team` |
| `OIDC_CLIENT_ID` | – (required) | client at the provider |
| `OIDC_CLIENT_SECRET` | – | confidential client; empty = public client (PKCE only) |
| `OIDC_ALLOWED_DOMAINS` | – (all) | allowed email domains, e.g. `company.com,company.de`; `ALLOWED_EMAILS` applies additionally |
| `OIDC_SCOPES` | `openid email profile` | must contain `openid` |
| `OIDC_TRUST_UNVERIFIED_EMAIL` | `false` | accept the email even without `email_verified: true` – only if the provider manages the addresses itself (see below). **Only together with `OIDC_ALLOWED_DOMAINS`**, otherwise startup aborts |
| `PUBLIC_URL` | – (required with OIDC) | public address of this server; the redirect address is derived from it |

Register as **Redirect URI** at the provider: `<PUBLIC_URL>/v1/auth/oidc/callback`. `PUBLIC_URL` must be the same address
that is entered in the app (the app only opens sign-in addresses of the configured server).

Flow in the app, without a local port: "Sign in with company account" opens the system browser and shows a code like
`K7QX-2MPA`. After signing in at the provider, the server's page asks for this code – the person **types it in from
their app**; the page does not show it. Only with a matching code does the server release the sign-in, and the app picks up
the session with a secret one-time code (`POST /v1/auth/oidc/poll`). Someone who is slipped a sign-in link started by
another person does not know the code; a click alone releases nothing. After 5 wrong entries the
flow is ended; after 10 minutes it expires. "Cancel" in the app deletes the flow on the server
(`POST /v1/auth/oidc/cancel` with the pickup code; always responds `{ok:true}`, even for an unknown flow). After that,
a still-open start link, the redirect from the provider and the code entry lead nowhere.

Security:
- Running flows are stored in the database (table `oidc_flows`, migration 7, SQLite and Postgres) with an expiry time,
  only with hashes of the code, pickup code, cookie and `state`; `nonce` and PKCE verifier only until the redirect. A restart
  in the middle of a flow loses nothing; several instances behind a load balancer share the flows. The
  per-minute cleanup deletes expired rows. At most 5000 open flows; beyond that `/begin` responds with 429.
- `state` is bound to the browser (HttpOnly cookie, `SameSite=Lax`, path `/v1/auth/oidc`); start link, `state`,
  code entry and pickup code can each be redeemed once (conditional updates, even with concurrent calls).
- Remaining risk: someone who gets the person to type in a code they tell them ("Please enter K7QX-2MPA") achieves
  the same as with any device code flow. The page explicitly warns about this.
- Only asymmetric signatures (RS/PS/ES); `none` and HMAC are rejected. Discovery, JWKS and token exchange only over
  https.
- Takeover via email: anyone who can freely enter an address at the provider could otherwise reach other people's accounts. Therefore
  only `email_verified: true` is accepted by default, and `OIDC_ALLOWED_DOMAINS` should be limited to your own domains.
  Entra ID usually does not return `email_verified`; there, set `OIDC_TRUST_UNVERIFIED_EMAIL=true` only with a single-tenant
  client and `OIDC_ALLOWED_DOMAINS` set to the tenant's verified domains. Without a domain list the
  server does not accept `OIDC_TRUST_UNVERIFIED_EMAIL=true` (startup aborts with a message).

## Running Alraune Cloud (hosted mode) locally

`deploy/compose.cloud.yml` starts the complete hosted service on one machine – without any outbound network connection:

| Service | Image | Role |
|---|---|---|
| `sync` | from `server/Dockerfile` | sync server with `HOSTED=true`, `NODE_ENV=production`, account pages under `/konto`, web view for links under `/l/…` |
| `postgres` | `postgres:16-alpine` | database (volume `pg-data`) |
| `minio` | `cgr.dev/chainguard/minio` (`MINIO_IMAGE`) | S3 for large files; bucket `alraune` is created as a directory at startup (volume `minio-data`). `minio/minio` is no longer published |
| `mailpit` | `axllent/mailpit` | catches all mails (sign-in codes, sign-in links, invitations); UI/API on `127.0.0.1:8025` |
| `caddy` | `caddy:2-alpine` | TLS in front (`tls internal`, local CA), the only way to reach the sync server: `https://localhost:8443` |

Start with one command (in the `server/` directory):

```sh
deploy/cloud-up.sh
# on first run creates deploy/.env.cloud with random secrets (Postgres, MinIO, AUTH_PEPPER, mock),
# builds the image and waits until all services are healthy (healthchecks, docker compose up --wait)
```

Then: account pages at `https://localhost:8443/konto`, caught mails at `http://127.0.0.1:8025`. The browser warns about
the local CA's certificate; to trust it, use
`docker compose -f deploy/compose.cloud.yml --env-file deploy/.env.cloud cp caddy:/data/caddy/pki/authorities/local/root.crt .`
(for Node/Electron: `NODE_EXTRA_CA_CERTS=root.crt`). To change ports and address: `HTTPS_PORT`, `PUBLIC_URL` (must
match), `MAILPIT_PORT` in `deploy/.env.cloud`; template `deploy/cloud.env.example`. A second file works with
`ALRAUNE_CLOUD_ENV=/path/env deploy/cloud-up.sh` (own `COMPOSE_PROJECT_NAME`). Stop:
`docker compose -f deploy/compose.cloud.yml --env-file deploy/.env.cloud down` (with `-v` including data).

Locally, payment goes through the **mock** (`BILLING_PROVIDER=mock`, `BILLING_MOCK_UNSAFE=true` – needed because the container
runs with `NODE_ENV=production`). For Stripe test mode, set `BILLING_PROVIDER=stripe`, `STRIPE_SECRET_KEY`,
`STRIPE_WEBHOOK_SECRET` and `BILLING_MOCK_UNSAFE=false`. App against the local cloud:
`LEITSTAND_CLOUD_URL=https://localhost:8443 NODE_EXTRA_CA_CERTS=root.crt` (address defined centrally in `src/shared/cloud.ts`;
without the variable the app uses `CLOUD_URL_DEFAULT`, i.e. https://cloud.alraune.work).

The hosted cloud runs at https://cloud.alraune.work on crew (`deploy/compose.crew.yml`, rolled out via
`sync-deploy.yml`), with mail sent through the Netcup web hosting and payment through Stripe in **test mode**: no real
payments are possible. Live mode is prepared (see "Going live"). Missing before switching (as of 2026-12-29):

- regular backups of database and files
- terms, withdrawal notice, payment and Stripe in the privacy policy, an imprint link on the account pages
- a withdrawal function (§ 356a BGB) and a cancellation button reachable without sign-in (§ 312k BGB)

Also open: S3 with TLS (then without `BLOB_S3_ALLOW_HTTP`).

## Account pages on the web (`/konto`)

Plain pages without a framework (`web/account.html`, `account.js`, `account.css`, `i18n.js`, styled like the link view),
strict CSP (`script-src 'self'`, no inline, no embedding). They need `PUBLIC_URL`; without it the
sign-in routes respond with 503 – links in mails are never built from the Host header.

- **Sign-in via email link**: `POST /v1/web/auth/email { email }` sends `PUBLIC_URL/konto/anmelden#t=<token>`
  (secret after `#`, so never in the server log or referrer), valid for 15 minutes, redeemable once
  (`POST /v1/web/auth/verify { token }`), 5 requests per address and 10 per IP in 15 minutes. Addresses that are not allowed
  (`ALLOWED_EMAILS`) get the same response without a mail.
- **Handoff from the app**: `POST /v1/web/auth/handoff { section? }` (app session) → one-time link, valid for 2 minutes;
  the app opens it in the browser ("Manage account", "Account in browser") and first checks that it points to the configured
  server and exactly `/konto/anmelden`.
- **Passkeys** (WebAuthn, without a library: `src/webauthn.ts`): registering in the browser session
  (`POST /v1/web/passkeys/options`, `POST /v1/web/passkeys`), signing in without email (`POST /v1/web/passkey/login/options`,
  `…/verify`, discoverable credentials). Checked are the origin (`PUBLIC_URL`), RP ID hash, user verification on the device,
  signature (ES256, EdDSA, RS256) and the signature counter (must not go backwards). No attestation (`none`).
  At most 10 passkeys per account. Passkeys only sign in to the account pages – they do not touch the app's keys
  (24 words).
- **Browser session**: cookie `__Host-alraune_web` (HttpOnly, Secure, SameSite=Strict), 12 hours. It only reaches
  the `/v1/web/…` routes and a fixed list of existing routes: `/v1/billing…`, `/v1/orgs…`, `/v1/invites…`,
  `/v1/me` – never spaces, log, devices or pairing. Every request needs the header `X-Alraune-Web: 1` and, if
  sent, `Origin` equal to `PUBLIC_URL` (CSRF); the only exception is the export download (read-only).
- **Billing and invoices**: the page calls `GET /v1/billing`, `POST /v1/billing/checkout` and `/portal` and redirects to the
  returned payment page; invoices from `GET /v1/billing/invoices` (`InvoiceWire[]`, `amount` in cents);
  without a payment provider (404) a notice is shown there.
- **Organization and seats**: via the org routes; names are encrypted and only appear as an ID. Admins
  invite by email.
- **Export data**: `GET /v1/web/account/export` → ZIP (uncompressed, streamed): `konto.json` (account, devices,
  sessions without tokens, passkeys without keys, spaces with role, organizations, links, subscription),
  `bereiche/<id>/objekte.json`, `bereiche/<id>/log/<object>.jsonl`, `bereiche/<id>/dateien/<blob>.bin`, `README.txt`.
  Contents are ciphertext; the app exports plaintext. At most 5 exports per hour; no ZIP64 (up to 4 GiB).
- **Delete account**: `GET /v1/web/account/deletion` shows what disappears, what stands in the way, the grace period
  (`graceDays`) and a scheduled date (`deleteAt`); `DELETE /v1/web/account { confirm: <email> }` only with a
  sign-in younger than 30 minutes. Things that stand in the way: an active subscription (cancel first – one canceled
  at period end does not matter), organizations and shared spaces whose only owner is the account and in which
  others are still present (hand them over in the app first).
  - **Grace period** (`ACCOUNT_DELETE_GRACE_DAYS`, default 14 days): `DELETE` only schedules the deletion (migration 13:
    `accounts.delete_requested_at`, `delete_after`) and responds `{ scheduled: true, deleteAt }`. Until then the
    account is **locked**: every app request gets **403** `code: "deletion_pending"` with the date and how to undo it
    (reading as well as writing, including `/v1/web/auth/handoff`), open live connections are closed with **4403**, new ones
    too (without counting as a failed attempt); the browser session no longer reaches billing, organizations, invitations and
    `/v1/me`. The account pages show the date, "Cancel deletion" (`POST /v1/web/account/restore`) and
    the export. Undoing requires a browser session – during the lock it can only be created via email link or
    passkey. App sessions are kept: after undoing, the app syncs again without signing in again.
  - **During the grace period**: billing – nothing new: checkout and portal are blocked, there cannot be an active
    subscription (obstacle), a canceled one runs out as booked; the provider's webhooks keep working.
    Shared spaces and organizations stay visible and usable for the other members without change.
    Invitations to organizations that disappear with the account (only this account is a member) are deleted when
    scheduling – otherwise someone could join and block the final deletion; other invitations
    (to the account, or from it to organizations with other members) stay until the final deletion.
  - **Final deletion** is done by the cleanup run (every minute, `sweepAccounts`) for accounts whose deadline has passed – the same
    path as immediate deletion, only if the scheduling is still in place (a concurrent undo wins). If an obstacle
    stands in the way at expiry (rare, e.g. the account was meanwhile handed a space with other members),
    the account stays locked and scheduled; the run keeps trying and writes a warning to the log.
  - **Mails** (via the mailer, link only from `PUBLIC_URL`): when scheduling (date, how to undo), when
    undoing and after the final deletion. A sending error does not stop anything (log only).
  - `ACCOUNT_DELETE_GRACE_DAYS=0`: immediately as before (response `{ deleted: true }`, "deleted" mail).

  Deletion happens in one transaction: own spaces (only this account is a member) including objects, log, keys,
  links and blobs (afterwards also in blob storage), organizations without other members, memberships (the remaining
  spaces get "key rotation due"), per-artifact permissions referring to the account, devices, app and
  browser sessions (open live connections are closed), passkeys, pending sign-ins and invitations. What the
  account wrote into other people's spaces stays there (it belongs to the shared content). Billing events
  stay without a reference to the account. **Deletion period**: database and blob storage after the grace period ends (at most
  about one minute later); in backups until the end of their retention – which is determined by operations (not yet
  defined); the account page therefore names no period for it.

## Plans and payment

Only for the **hosted service** (`HOSTED=true`). Self-hosted there are no plans, no limits and no
billing page: `GET /v1/billing` reports `hosted:false`, plan `enterprise`, all limits `null` or `orgs:true`,
provider `none`; storage keeps being governed by `QUOTA_BYTES`.

When hosted, the server enforces the limits of the applicable plan and responds with **HTTP 402**
`{ "code": "limit", "error": "Free allows 2 devices – upgrade under Billing" }`. Checked are new devices and
storage (then replaces `QUOTA_BYTES`; counts towards the space owner), sharing, links, organizations and seats via
`LimitChecker.check(account, kind, spaceOrOrg?)`; seats count towards the organization's paying account.

**Downgrade without data loss:** when `free` applies again (cancellation ended, grace period over), everything is
kept. If the account is above a limit, it is **read-only**: reading, feed and export work; the server rejects new writes and
uploads into its spaces with 402 – message e.g. "Read-only: 1.3 GB used, Free allows 1 GB – reading and export
still work. Free up space or upgrade under Billing". Compaction that does not grow keeps working (that is how
the app frees up space). `GET /v1/billing` reports the state in `readOnly` and the reason in `downgraded`.

### Values and where they belong

| Variable | Default | Meaning |
|---|---|---|
| `BILLING_PROVIDER` | development `mock`, production `none` | `mock`, `stripe` or `none` (no subscription, everyone stays on `free`) |
| `TIERS_JSON` | default (below) | plans as a JSON list: `{ tier, name, priceMonthly, priceYearly?, currency, perSeat?, limits: { devices, storageBytes, shareMembers, links, orgs, seats, fileBytes }, stripePriceMonthly?, stripePriceYearly? }`; `null` = unlimited or "on request", prices in currency units (6 = €6); if `priceYearly` is missing it is calculated from the monthly price and the yearly discount; `free` is required |
| `TIERS_FILE` | – | path to a file with the same JSON (e.g. mounted as a volume/secret); applies if `TIERS_JSON` is missing |
| `BILLING_YEARLY_DISCOUNT_PERCENT` | 16.67 (2 months free) | discount for yearly payment, 0 to below 100 |
| `BILLING_GRACE_DAYS` | 7 | grace period after a failed payment (0–60 days), after that `free` applies |
| `BILLING_PRORATION` | `always_invoice` | changing seats: bill pro rata immediately, `create_prorations` (with the next invoice) or `none` |
| `BILLING_CHECKOUT` | on | `off`: no new subscriptions, existing ones keep running |
| `BILLING_MOCK_SECRET` | random per start | the mock's HMAC key for its webhooks |
| `BILLING_MOCK_UNSAFE` | – | allows the mock despite `NODE_ENV=production` (staging only – it unlocks plans without payment) |
| `STRIPE_SECRET_KEY` | – | secret key; only `sk_test_…`/`rk_test_…` are accepted, anything else aborts the startup unless `STRIPE_LIVE=true`; live only a restricted key |
| `STRIPE_LIVE` | – | `true` allows a key that is not a test key |
| `STRIPE_WEBHOOK_SECRET` | – | signing secret of the webhook endpoint (`whsec_…`) |
| `STRIPE_PORTAL_CONFIGURATION` | – | customer portal configuration (`bpc_…`) of Alraune; without it the portal answers 503 – the account's default configuration is never used, it may belong to another product |
| `STRIPE_PORTAL_CONFIGURATION_SEATS` | – | the same for subscriptions with several seats: only month/year, no switch to a plan without seats (Stripe keeps the quantity and would charge it several times) |
| `STRIPE_AUTOMATIC_TAX` | off | `true`: EU VAT via Stripe Tax (`automatic_tax`), billing address and VAT ID in checkout |
| `PUBLIC_URL` | from the request | public address for return links; required with `NODE_ENV=production`, `HOSTED=true` and a billing provider |

Price IDs (`price_…`) are set per plan in `TIERS_JSON`/`TIERS_FILE` (`stripePriceMonthly`, `stripePriceYearly`). Example:

```json
[
  { "tier": "free", "name": "Free", "priceMonthly": 0, "currency": "EUR",
    "limits": { "devices": 2, "storageBytes": 1073741824, "shareMembers": 3, "links": 3, "orgs": false, "seats": null } },
  { "tier": "pro", "name": "Pro", "priceMonthly": 6, "currency": "EUR",
    "stripePriceMonthly": "price_…", "stripePriceYearly": "price_…",
    "limits": { "devices": null, "storageBytes": 53687091200, "shareMembers": null, "links": 50, "orgs": false, "seats": null } },
  { "tier": "team", "name": "Team", "priceMonthly": 10, "currency": "EUR", "perSeat": true,
    "stripePriceMonthly": "price_…", "stripePriceYearly": "price_…",
    "limits": { "devices": null, "storageBytes": 53687091200, "shareMembers": null, "links": 50, "orgs": true, "seats": 10 } }
]
```

Default without `TIERS_JSON`: **Free** 2 devices, 1 GB, files up to 100 MB, sharing with 3 people per space, 3 links, no organizations ·
**Pro** €6/month (€60/year) unlimited devices, 50 GB, unlimited sharing, 50 links · **Team** €10 per seat per month
(€100/year) like Pro plus organizations, seats as booked (at most 10) · **Enterprise** without limits, on request.

### Endpoints

Contract in `packages/protocol/src/wire-share.ts` (`BillingWire`, `InvoiceWire`):

| Call | Effect |
|---|---|
| `GET /v1/billing` | plan, status, `renewsAt` (end of period), `interval`, `seats`, `cancelAtPeriodEnd`, `graceUntil`, `downgraded`, `readOnly`, limits, usage, plans |
| `POST /v1/billing/checkout` `{ tier, interval, seats? }` | payment page → `{ url }`; `seats` only for per-seat plans (default: occupied seats of your own organization). With an active subscription 409 – change via the portal |
| `POST /v1/billing/portal` | management page (payment method, address, invoices, plan change) → `{ url }` |
| `POST /v1/billing/seats` `{ seats }` | change seats, billed pro rata; not below the occupied seats |
| `POST /v1/billing/cancel` / `resume` | set / undo cancellation at period end; the plan applies until the end |
| `GET /v1/billing/invoices` | invoices, newest first (amounts in cents, link to the invoice at the provider) |
| `POST /v1/billing/webhook` | from the provider, without sign-in, signature over the raw body |
| `GET /billing/return?status=…` | return page after checkout/portal |

State changes reach the database **only via the webhook**, including those triggered by the server itself (seats,
cancellation). Each event is processed exactly once per provider and ID (`billing_events`); events older than
the last applied one are discarded, and a canceled subscription does not come back to life. Invoices without account metadata
are assigned via the subscription ID. After every change the account receives the live event `{ "type": "billing" }`.

**Grace period:** the first failed payment sets `past_due` and `graceUntil = now + BILLING_GRACE_DAYS`;
further failures do not extend it. Until then the plan applies, afterwards `free` (`downgraded.reason = grace_expired`),
without a polling job – the server calculates it on every request. A successful payment restores the plan.
Likewise, after a cancellation `free` applies from the end of the period, even if the provider's final event is missing.

### Test mode

**Mock** (`BILLING_PROVIDER=mock`): checkout and portal show a page under `/billing/mock/<id>`
"Test payment – no money is charged": *Pay*/*Cancel* or *Cancel at period end*, *Undo cancellation*,
*Make payment fail (test)*, *Settle outstanding payment (test)*. Each click creates an event including an invoice, signs it like
Stripe (`t=…,v1=…`, HMAC-SHA256 with `BILLING_MOCK_SECRET`, header `Alraune-Mock-Signature`) and sends it in-process to
`/v1/billing/webhook` – the same path as a real provider. Seats and cancellation via the API work the same way.

**Stripe** (`BILLING_PROVIDER=stripe`): calls through a thin HTTP layer (`src/billing/stripe-api.ts`, no SDK,
fixed API version, idempotency keys): Checkout Session (`mode=subscription`, price ID and quantity, `client_reference_id`,
metadata on session and subscription, optionally `automatic_tax`), customer portal, subscription changes (`items[0][quantity]` with
`proration_behavior`, `cancel_at_period_end`). Mapped events: `checkout.session.completed`,
`customer.subscription.created/updated/deleted` (plan from the price ID, otherwise `metadata.tier`), `invoice.paid`,
`invoice.payment_succeeded`, `invoice.payment_failed`. Normal tests run against a local replica (`test/fake-stripe.ts`).
`test/billing-stripe-sandbox.test.ts` runs the whole flow (purchase, seats, cancellation, returning customer, failed payment)
against the real sandbox with webhooks from Stripe; it only starts with `STRIPE_SANDBOX_KEY` (test key), `TIERS_JSON`,
`STRIPE_PORTAL_CONFIGURATION`, `STRIPE_PORTAL_CONFIGURATION_SEATS` and the Stripe CLI, and deletes its customer at the end.

**Shared Stripe account:** the account also belongs to other products (Issora, NEXUS), and every webhook endpoint receives the
events of the whole account. Checkout sessions, subscriptions, prices, portal configurations and the live
products and webhook of Alraune carry `metadata.app = alraune`. Checkouts without this mark,
subscriptions without the mark or one of the prices from `TIERS_JSON`, and invoices of unknown subscriptions are ignored and
not recorded. Never use, change or archive objects of the other products, the default portal configuration or account-wide
settings.

### Going live

State on 2026-12-29: test mode. The live products, prices, portal configurations and the webhook endpoint (disabled) exist, their
values are in `.env.stripe-live` on the server. Live mode ran for under half an hour that day, without a purchase. Once the
missing points above are done, only step 2 is left.

A rollout never changes the mode: `sync-deploy.yml` only passes an image tag to `deploy.sh`, which starts the containers with
the `.env.cloud` on the server; only `stripe-mode.sh` changes the mode there.

The current server image must be deployed first and `compose.cloud.yml` on the server must pass on the `STRIPE_…` variables
(until the portal configurations are set, the billing portal answers 503). Then two scripts on the server
(`/opt/alraune-cloud`, copied by hand from `deploy/`). Once for the sandbox, so that there is a way back:
`./stripe-setup.sh test && ./stripe-mode.sh test`. Then:

1. `./stripe-setup.sh live --key-only` asks for a restricted live key (hidden input; a key with full access is rejected) and
   stores it, also to replace it later (then run `./stripe-mode.sh live`, and only after that revoke the old key). `./stripe-setup.sh live` creates only what is missing: products
   `alraune_pro`/`alraune_team`, four prices (amounts from `TIERS_JSON`, as final prices), two portal configurations and the webhook
   endpoint, disabled at first. Key, signing secret and IDs go to `.env.stripe-live` (mode 600). `stripe-setup.sh test`
   does the same for the sandbox.
2. `./stripe-mode.sh live` backs up `.env.cloud`, takes over the live values, restarts the sync service, enables its
   endpoint and disables the one of the other mode. Customers and subscriptions exist only in one mode: if the database has some from the sandbox, the script stops;
   `--forget-subscriptions` dumps the database to `backups/` and removes them.

`STRIPE_AUTOMATIC_TAX` stays off as long as the operator is a small business under § 19 UStG (no VAT may be shown).

**Way back:** `./stripe-mode.sh test` (as long as there are no live subscriptions). With paying customers do not switch back;
to stop new purchases, set `BILLING_CHECKOUT=off` in `.env.cloud` and run
`SYNC_TAG=$(cat .deployed) docker compose -f compose.cloud.yml -f compose.crew.yml --env-file .env.cloud up -d --wait sync`
(a plain restart does not take over the value). Removed sandbox subscriptions
come back only from the dump (`pg_restore --data-only -t subscriptions -t invoices -t billing_events`).

## Development

```sh
cd server
npm install
npm test          # SQLite
# additionally Postgres (throwaway container, password only for the test):
POSTGRES_PASSWORD=alraune docker compose -p alraune-sync-dev --profile postgres up -d postgres
ALRAUNE_TEST_PG=postgres://alraune:alraune@127.0.0.1:55439/alraune npm test
POSTGRES_PASSWORD=alraune docker compose -p alraune-sync-dev --profile postgres down -v
npm run build     # dist/server.js (one bundle including packages/protocol)
```

Base images: `postgres` is pinned by digest in `docker-compose.yml`. `node:24-alpine` in the `Dockerfile` is
not yet (the digest could not be determined without network access) – before production use, get the digest with
`docker buildx imagetools inspect node:24-alpine` and enter it as `FROM node:24-alpine@sha256:…`.

Limitations of this version: a single process (rate limits and live events in memory). Large files are held entirely in the
server's memory, but only one part at a time (at most `BLOB_PART_MAX_BYTES`).
