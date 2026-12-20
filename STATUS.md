# Repository status

Target host: **SillyTavern 1.19.1**.

## Adaptation completed in source

- Replaced TauriTavern 2.5.1 ChatHandle and extension-store dependencies with a SillyTavern 1.19.1 context adapter.
- Session databases and immutable lineage snapshots use browser IndexedDB.
- Plugin preferences use `extensionSettings`; chat lineage pointers use `chatMetadata`.
- Prompt injection uses `CHAT_COMPLETION_PROMPT_READY`; generated machine blocks are stripped during `MESSAGE_RECEIVED`, and legacy blocks are sanitized from Chat Completion prompt copies.
- Removed the incompatible `minimum_client_version: 2.5.1` manifest gate.

## Update path\n\n- Plugin version checks use GitHub REST Contents API; they do not call SillyTavern's native Git version/update endpoints.\n- A newer version exposes the official branch ZIP for manual replacement. Browser-side extension code cannot safely overwrite the server-side extension directory, so this is a download-assisted update, not silent auto-install.\n- Native SillyTavern extension-manager Git timeouts remain outside the plugin's control.\n\n## Validation

- Added regression coverage for legacy machine-block removal from text and multimodal prompt messages; CI result pending.
- JavaScript syntax checks and manifest JSON parse passed.
- Official 1.19.1 source was checked for context properties, prompt-ready event payload, and message event arguments.

## Still requires the user's live 1.19.1 environment

- Install/load smoke test.
- Whether native chat duplication preserves the extension metadata lineage pointer.
- Gemini adherence to the memory increment protocol.
- Long-chat, swipe, edit/delete and browser storage behavior.

This is a compatibility Beta, not a fully accepted release. The offline tests do not substitute for an actual install test.
