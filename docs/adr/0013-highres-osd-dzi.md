# 0013. High-res photos as OpenSeadragon deep-zoom tiles on the CDN

**Status:** Accepted

## Context

Curators hold high-resolution specimen TIFFs (in Dropbox) that are far too large to serve whole.
The original site offered deep-zoom via a legacy Zoomify viewer. A static site
([0001](0001-static-no-server.md)) has no image server to tile on demand, so tiling must happen
ahead of time and the tiles must live on the CDN ([0007](0007-bunny-cdn-images.md)). The tiling
run is large (~1 TB, thousands of images) and must survive interruption, retries, and reruns
without redoing work or corrupting state.

## Decision

Serve high-res species photos as **OpenSeadragon (OSD) deep-zoom (DZI) tiles in WebP** on the
Bunny CDN, produced by a **resumable, manifest-driven, idempotent local pipeline**: Dropbox ingest
→ libvips DZI tiling (`scripts/tile-photos.ts`, `tile-config.json`) → bulk Bunny upload
(`scripts/upload-tiles.ts`). A per-species **`high_res_available`** flag (from
`data/species-photos.json`) gates the OSD viewer in the factsheet lightbox; a one-species E2E
pilot preceded the bulk run (v2.2).

*A browser check now opens this viewer on every build in CI; what it requires, which does not include
tiles loading, is in [ADR 0035](0035-browser-smoke-gate.md), amendment of 2026-12-29.*

## Amendment, 2026-12-29: a tile set that cannot be opened ([#509](https://github.com/pnwinsects/pnwmoths/issues/509))

When a photograph's `.dzi` description cannot be loaded, the lightbox shows that photograph as a
plain image, as it does one with no tiles, instead of OpenSeadragon's error message. The image is
the one the species page's main slot shows (for a tiled photograph, the 530px copy of the tile set's
thumbnail), which is kept apart from the tiles on the CDN. It stays plain until the viewer is closed,
so that stepping back to it does not flash the error or ask again; opening the viewer again tries
again. A viewer that has not finished opening is destroyed, not given the next tile set, because
OpenSeadragon 6.1 does not drop a request when `open()` is called again: the earlier one's failure
is then raised over the later photograph. So `viewer.open()` reuses a viewer (below) only once it has
opened. Tiles that fail after their description has loaded are not handled.

## Consequences

- Deep-zoom works with no image server; the browser fetches pre-tiled WebP DZI directly from the CDN.
- WebP tiles are ~30% smaller than JPEG; `viewer.open()` swaps DZI sources for prev/next specimen
  navigation without destroying the OSD instance.
- **Pipeline conventions that keep long runs safe** (regressions here corrupt a multi-hour run):
  - **`DRY_RUN` guard before the API-key guard**, so `DRY_RUN=1` pre-flight inspection needs no
    real key.
  - **`advanceStatus(row, 'uploaded')` before deleting tile files** — status is committed to the
    row before `rm`, so a failed delete still marks the row done and the next run skips it safely.
  - **Self-contained per-script helpers** (`redact`, `withRetry`, `logStage`, `walk`) copied into
    each script rather than shared-imported, so each script runs independently.
- The manifest (`data/species-photos-manifest.csv`) with per-row status + content-hash makes every
  stage resumable and idempotent; a vertical-slice pilot surfaced URL/CORS/format issues at zero
  bulk cost before committing to the full run.
