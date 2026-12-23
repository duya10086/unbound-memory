# Resource repository integration

The resource center uses three separate repositories with distinct trust and write boundaries.

| Repository | Visibility | Purpose | Resource-center behavior |
|---|---|---|---|
| `duya10086/u-assets-7f3c2` | Public | Reviewed releases | Public catalog and file reads; no write path in the UI |
| `duya10086/unbound-drafts` | Private | Research, architecture, experiments and unfinished specifications | Never loaded as importable resources |
| `duya10086/unbound-uploads` | Private | User presets, character cards, worldbooks and personal originals | Authenticated catalog reads, downloads and uploads |

## Personal upload catalog

The personal repository has its own `catalog.json`. Supported paths are:

- Presets: `presets/<resource-id>-v<version>.json`
- Character cards: `character-cards/<resource-id>-v<version>.json` or `.png`

Only importable preset and character-card records are currently displayed by the resource center. Worldbooks and other personal files can be stored in their own directories but are not yet imported by the current SillyTavern adapter.

## Token handling

A GitHub Fine-grained personal access token must be restricted to the `unbound-uploads` repository with Contents read/write permission. The resource center keeps it in page memory only. It is not written to extension settings, IndexedDB, localStorage, source files or repository contents.

Private catalog and file reads use the authenticated GitHub Contents API. Files above the inline Contents response limit are fetched through the authenticated Git Blob API. Public official downloads continue to use the raw file endpoint.

## Data boundaries

- The official catalog is read-only from the resource center.
- Personal uploads modify only the personal repository's files and catalog.
- Drafts are never exposed as importable resources.
- A personal resource is not an official release until it has been reviewed and deliberately published into the official repository.


## Plugin scripts
Personal plugin scripts are stored under `scripts/` and can be uploaded/downloaded as ordinary files. Supported formats are JS, MJS, CSS and JSON. The resource center never executes downloaded or uploaded scripts automatically; downloading is a file transfer only. Review script contents before installing them into SillyTavern.
