# Contributing

Thanks for wanting to improve Alraune. Issues and pull requests are welcome.

## Before you start

- **Bugs:** open an issue with steps to reproduce, your OS version, Alraune version and the
  affected harness.
- **Larger changes:** please open an issue first so we can agree on the direction before you
  invest time.
- **Security vulnerabilities:** not as an issue, see [`SECURITY.md`](SECURITY.md).

## Development

```bash
npm install
npm run dev
```

Before opening a pull request:

```bash
npm run typecheck
npm test
npm run build
```

For the sync server in `server/`, run `npm ci`, `npm run typecheck` and `npm test`
in that folder. Architecture and rules are described in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

Important:

- Internal identifiers stay `leitstand` (keychain entry, bundle identifier, environment variables);
  otherwise existing installations lose their data and stored secrets.
- No home-made cryptography: only the existing building blocks from `packages/protocol`.
- Tests run against a fake harness (`scripts/fake-harness`), never against real accounts.

## Licensing of your contributions

Each part is under its own license:

| Folder | License |
|---|---|
| everything except `server/` (app, `packages/protocol`, `mobile/`, docs) | Apache 2.0 (`LICENSE`) |
| `server/` | AGPL 3.0 (`server/LICENSE`) |

By contributing, you license your contribution under the license of the folder it lands in.

### Developer Certificate of Origin (all contributions)

Please sign off every commit with `git commit -s`. This confirms the
[Developer Certificate of Origin 1.1](https://developercertificate.org/): you have the right to
submit the contribution under the project's license. The line looks like this:

```
Signed-off-by: First Last <address@example.com>
```

### Contributor License Agreement (`server/` only)

For changes under `server/` we additionally need your agreement to the
[Contributor License Agreement](CLA.md). It allows the project to offer the server code under
other terms in addition to the AGPL, for example to companies that cannot use the AGPL. Your
contribution always remains available under the AGPL as well. A bot asks you on your first pull
request; you agree by posting a comment.

## Conduct

The [Code of Conduct](CODE_OF_CONDUCT.md) applies.
