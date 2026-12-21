# Repository status

Product: **无界·创作工具箱**  
Target host: **SillyTavern 1.19.1**  
Current version: **0.3.0-beta**

## Preserved existing capability

- Existing memory engine, per-chat IndexedDB database, immutable snapshots, and chat metadata lineage remain in place.
- The memory namespace and database key are intentionally unchanged to preserve existing user data.
- Chat Completion prompt injection and memory protocol sanitization remain in the existing entrypoint.

## Modular foundation added

- `core/module-manager.js`: independent module lifecycle registry; one module startup failure does not block other modules.
- `resources/github-library.js`: repository parsing, catalog validation, GitHub catalog reading, and safe raw-file URL construction.
- `modules/presets/parser.js`: JSON preset inspection, prompt-field and variable discovery, with original object preserved.
- `modules/characters/parser.js`: JSON card inspection and PNG chara/ccv3 metadata extraction.
- `test/module-foundation.test.js`: initial automated tests for the new foundation.
- Updated visual styling with layered surfaces, cards, focus states, responsive controls, and subtle interaction feedback.

## Not yet implemented

- Full workspace navigation and dedicated module pages.
- Resource center UI and local resource inventory.
- GitHub upload/write authorization.
- Official vs user-modification upload channels and three-way version comparison.
- SillyTavern native character import and preset installation adapters.
- Full compressed iTXt PNG metadata handling and wider third-party preset compatibility.
- Narrative module.

## Preservation and safety

- Do not change the existing memory IndexedDB name, namespace, or chat database key without a migration plan.
- Resource uploads must never target the official directory when the user selects personal modifications.
- Unknown preset/card fields must be preserved.
- Imported resource content is data only; never execute scripts from resource files.
- GitHub write credentials must not be committed or exposed to page scripts.

## Validation

- CI runs `npm test` and `npm run check`.
- Live installation and UI verification in the user's SillyTavern 1.19.1 environment are still required.


## Resource center progress

- Connected public library: `duya10086/u-assets-7f3c2`.
- Catalog browsing, search, type filtering, and file downloads are integrated.
- Personal uploads support JSON/PNG files, SHA-256 metadata, and catalog registration under `user-modifications/` only.
- Upload token is runtime-only; recommend a fine-grained PAT limited to this repository with Contents read/write.
- Not yet implemented: native SillyTavern preset/character import, editing/revision comparison UI, and full browser-side verification against the resource SHA-256 field.
- Public GitHub repo remains discoverable in principle; low-profile naming/metadata only reduces casual discovery.
