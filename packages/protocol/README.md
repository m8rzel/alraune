# @alraune/protocol

Shared crypto and protocol components of Alraune: the app, the server and the web view use the same building blocks.
License: Apache 2.0 (see LICENSE). Design and threat model: `docs/CRYPTO.md` in the repo.

**Not yet externally audited.** All primitives come from libsodium (XChaCha20-Poly1305, X25519, Ed25519, BLAKE2b)
and @scure/bip39; nothing is invented here, only composed.
