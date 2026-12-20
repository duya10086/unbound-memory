# Repository status

This repository is being prepared as the canonical source repository for the Unbound Memory TauriTavern extension.

## Validation already performed on the packaged Beta v0.1 archive

- 28 offline Node tests passed.
- The packaged JavaScript files passed syntax checks.
- JSON manifests parsed successfully.
- The TauriTavern v2.5.1 public API/source audit was completed.

## Important

The repository is not yet a verified installable release. The source files must be synchronized with the tested Beta v0.1 archive, then CI and a real TauriTavern 2.5.1 + Gemini smoke test must pass. In particular, do not install from this repository until the complete adapter entrypoint and matching tests are present.

Known unverified runtime items:
- Extension loading in the user's installation.
- Gemini compliance with the hidden memory-increment protocol.
- Whether native chat duplication preserves extension metadata.
- Agent Mode is not supported by this Beta.
