# Security

## Reporting vulnerabilities

Please do **not** report security vulnerabilities as a public issue. Report them privately via
GitHub: in the repo under **Security → Report a vulnerability**
([Private Vulnerability Reporting](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability)).

Helpful details:

- affected part (app, sync server, protocol, mobile app) and version or commit,
- steps to reproduce and what an attacker can achieve with it,
- whether the vulnerability is already known elsewhere.

We usually acknowledge receipt within a few days and let you know the next steps.
Please give us time to ship a fix before publishing details. Responsible reporters
are credited in the release notes if they wish.

## Supported versions

Security fixes are only provided for the latest state of `main` and the latest version
of the app. For the hosted service (Alraune Cloud) we deploy fixes ourselves.

## Cryptography status

Sharing and sync are end-to-end encrypted, **but the protocol and the code have not been
externally audited**. Design, threat model and known limits are described in
[`docs/CRYPTO.md`](docs/CRYPTO.md). Findings about it are especially welcome.

## Out of scope

- Attacks that already require full access to the unlocked Mac.
- Vulnerabilities in the connected CLIs themselves (Claude Code, Codex, Gemini CLI, OpenCode, Grok);
  please report those directly to their vendors.
- Load and denial-of-service testing against Alraune Cloud.
