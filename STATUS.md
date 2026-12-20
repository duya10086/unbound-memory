# Repository status

Canonical source repository for the Unbound Memory TauriTavern extension.

## Source synchronization

The tracked runtime files (`index.js`, `memory-core.js`, `protocol.js`, `snapshot-chain.js`, `manifest.json`, `package.json`, `style.css`, README and API audit) were byte-for-byte checked against the packaged Beta v0.1 archive before this repository update.

## Validation

- Packaged Beta v0.1: 28 offline Node tests passed.
- Repository CI suite: focused smoke/regression tests for session isolation, snapshot fork/replay, POV filtering, state projection and protocol stripping.
- Syntax and manifest checks run by `npm run check`.
- GitHub Actions runs on pushes to main and pull requests.

## Not yet verified

These require the user's actual TauriTavern 2.5.1 + Gemini environment and cannot be inferred from offline tests:

- Extension loading and host API behavior.
- Gemini compliance with the hidden memory-increment protocol.
- Whether native chat duplication preserves extension metadata.
- Long-chat, multi-swipe, edit/delete and mobile behavior.

Agent Mode is not supported by this Beta. Do not describe this repository as a fully accepted production release until the runtime checks above are completed.
