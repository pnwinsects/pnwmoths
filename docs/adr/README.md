# Architecture Decision Records

Decisions with rationale and rejected alternatives. Add a numbered record when a decision is made;
mark superseded records rather than deleting them. Most were retro-recorded during the 2026-07
migration off the prior planning workflow.

For the domain vocabulary these records use, see [CONTEXT.md](../../CONTEXT.md); for what the
product is and who it's for, see [PRODUCT.md](../../PRODUCT.md).

| # | Decision | Status |
|---|----------|--------|
| [0001](0001-static-no-server.md) | Static files only — no server or database at runtime (the load-bearing constraint) | Accepted |
| [0002](0002-flat-files-over-cms.md) | Data as flat CSV + per-species Markdown instead of a headless CMS | Accepted |
| [0003](0003-eleventy-ssg.md) | Eleventy as the SSG (over Hugo/Astro) for ~700 data-driven species pages | Accepted |
| [0004](0004-duckdb-parquet.md) | DuckDB for build-time joins; per-species Parquet + hyparquet for async client loading | Accepted |
| [0005](0005-lit-light-dom.md) | Lit web components in light DOM so Pico CSS and Leaflet work; no-JS degradation mandatory | Accepted |
| [0006](0006-pagefind-search.md) | Pagefind for static full-text search; occurrence data excluded from the index | Accepted |
| [0007](0007-bunny-cdn-images.md) | Images served from the Bunny CDN; Git LFS purged; `CDN_BASE_URL` a public constant | Accepted |
| [0008](0008-deploy-bunny-additive.md) | Deploy = additive `_site` upload to Bunny on push to `main`; GitHub Pages is manual staging | Accepted |
| [0009](0009-bunny-cache-policy.md) | Bunny cache policy: fresh HTML/JSON/Parquet, long-TTL hashed assets, no manual purge | Accepted |
| [0010](0010-slug-foreign-key.md) | `species_slug` is the canonical, self-documenting foreign key and URL segment | Accepted |
| [0011](0011-typescript-pipeline.md) | Full TypeScript via Node native type-stripping; `tsc --noEmit` + TS-only guard as CI gates | Accepted |
| [0012](0012-identify-static-key.md) | `/identify/` reimplements the Lucid3 key as a static client-side bitset matrix | Accepted |
| [0013](0013-highres-osd-dzi.md) | High-res photos as OpenSeadragon DZI/WebP tiles on the CDN via a resumable local pipeline | Accepted |
| [0014](0014-districts-offline-writeback.md) | Administrative districts by additive-only offline write-back with a non-blocking QC report | Accepted |
| [0015](0015-data-driven-gating.md) | Public-visibility gating via data-driven deny-lists and a single `shown` predicate | Accepted |
| [0016](0016-tribe-hierarchy-level.md) | Tribe as a conditional level (family → subfamily → tribe? → genus → species), backfilled from the reference DB | Accepted |
| [0017](0017-reproducible-committed-artifacts.md) | Committed build artifacts carry no build timestamp and must be byte-reproducible | Accepted |
| [0018](0018-phenology-reared-exclusion.md) | Phenology graphs exclude reared/immature records via a notes keyword scan (no foodplant terms) | Accepted |
| [0019](0019-legacy-link-telemetry-from-logs.md) | Missed legacy redirects are recovered from CDN access logs via a shared resolver, not a client beacon | Accepted |
| [0020](0020-inert-modal-focus-containment.md) | Modal focus is contained with `inert` (through `<body>`'s children) rather than a keydown focus trap | Accepted |
| [0021](0021-sharing-metadata.md) | Share previews from derived factsheet prose + CDN photos, absolute URLs via `SITE_ORIGIN`, one committed fallback card | Accepted |
| [0022](0022-pregenerated-image-derivatives.md) | Image variants pre-generated offline under `derived/`, guarded by a committed manifest; Bunny Optimizer retired | Accepted |
| [0023](0023-runbook-schema-guard.md) | Runbook CSV schemas checked mechanically — complete tables, sample rows, and prose column names resolved per-document | Accepted |
| [0024](0024-html-validity-gate.md) | `build:check-html` fails the build on a malformed or unknown start tag in `_site/` | Accepted |
| [0025](0025-manifest-locks.md) | Pipeline manifests guarded by a pid lock taken before the read; the sequential build and one-shot migrations are not | Accepted |
| [0026](0026-inaturalist-project-sync.md) | iNaturalist records live in a separate, machine-owned `data/records-inat.csv`; reconciliation is destructive so it never touches the curator file | Accepted |
| [0027](0027-no-link-check-cache.md) | The link check keeps no result cache — it still checks every link, but only its 35 external URLs were ever cacheable (internal links are `file://`, CDN images are excluded and manifest-checked) | Accepted; superseded in part by 0069 |
| [0028](0028-link-rot-reporting.md) | Broken external links reported to one self-closing GitHub issue, listed only after two consecutive weekly failures | Accepted; superseded in part by 0069 |
| [0029](0029-removing-a-species.md) | Removing a species deletes its row and every record outright — not a move to the deny-list, and no tombstone redirect | Accepted |
| [0030](0030-checklist-order-from-mpg.md) | Checklist order comes from the MPG taxon list, superseding the legacy-CMS nested-set extraction | Accepted; refined by 0061 and 0062 |
| [0031](0031-checklist-page.md) | The Checklist is its own server-rendered page, not a mode of Browse; its list is excluded from the search index | Accepted |
| [0032](0032-curation-log.md) | Curatorial decisions get their own append-only log (`docs/curation-log.md`), separate from ADRs | Accepted |
| [0033](0033-referential-integrity-gate.md) | Every species reference is declared in one table and checked before the build; known orphans held in a self-expiring ratchet | Accepted |
| [0034](0034-generated-artifacts-merge-curator-fields.md) | Generators merge into their committed artifact — curator fields and untouched entries survive a scoped run | Accepted |
| [0035](0035-browser-smoke-gate.md) | The built bundle is driven in a real headless browser before it ships; every other gate reads bytes | Accepted |
| [0036](0036-cdn-inventory-by-accountability.md) | The CDN is inventoried by accountability — every object joined to what explains it, findings reported both directions, advisory only | Accepted |
| [0037](0037-curation-reports-published-unlinked.md) | Every advisory report is listed at an unlinked, `noindex` `/curation/` index, driven by one manifest shared with the copy step | Accepted |
| [0038](0038-photo-identity-is-data-not-filename.md) | A photograph's species lives in `data/photo-determinations.csv`, not in its filename; filenames are permanent opaque identifiers | Accepted |
| [0039](0039-photo-display-selection-by-weight.md) | `weight` alone selects which photograph a surface shows; the never-populated `navigational` flag is removed and the seven display rules are written down | Accepted |
| [0040](0040-photo-display-module.md) | One module owns photo display selection; the location index it derives is checked against the emitted HTML on every build | Accepted |
| [0041](0041-account-shows-photos-tiles-do-not-cover.md) | A tiled species account shows its tiles *and* every catalogued photograph no tile covers; tiles supersede only the same specimen and view | Accepted |
| [0042](0042-inat-life-stage-gates-record-date.md) | The iNaturalist sync keeps an observation's date only when it is annotated Adult; otherwise the date moves into `notes` and no column is added | Accepted |
| [0043](0043-checklist-combines-areas-as-union.md) | The Checklist filter combines areas as a union, pinned one at a time as removable chips; the single-area selects are unchanged | Accepted |
| [0044](0044-record-id.md) | Every `records.csv` row carries an opaque, never-reused `record_id`, minted by `npm run records:assign-ids`; the build refuses a blank or duplicate | Accepted |
| [0045](0045-manifest-honours-determinations.md) | `photos:investigate` files a determined photograph under the curator's species and letter as `resolved-via-determination`, which is tileable | Accepted |
| [0046](0046-tile-caption-from-sole-covered-row.md) | A tile's caption carries the label data of the one catalogued photograph it supersedes; when two share its letter and view, it carries none | Accepted |
| [0047](0047-out-of-bounds-records-held-in-records-csv.md) | A record outside the publishing bounds but plausibly regional is kept in `records.csv`, left out of everything served, and listed on `/curation/` every build; a typo outside the region still fails | Accepted |
| [0048](0048-key-scores-one-row-per-species.md) | The identification key is scored in `data/key-scores.csv`, one species per row by binomial, with a derived template for the species it lacks and an additive merge | Accepted |
| [0049](0049-vite-builds-entries-not-pages.md) | Vite builds three client entries and never reads a page; Eleventy loads them through `{% viteEntry %}` from Vite's manifest, and `public/` is an Eleventy passthrough | Accepted |
| [0050](0050-legacy-wwu-hostnames.md) | The five retired `biol.wwu.edu` hostnames are claimed by our pull zone and 301 into the new site, guarded by `verify:legacy-hostnames` because log-derived telemetry cannot see a hostname that refuses every request | Accepted |
| [0051](0051-denoising-legacy-link-queue.md) | Automated traffic is filtered out of the #181 legacy-link queue before the per-day cap discards real URLs, with the removed volume disclosed rather than hidden; the site serves `robots.txt` and `sitemap.xml` | Accepted |
| [0052](0052-legacy-site-local-docker.md) | The retired legacy Django site is kept as a pre-built, read-only, offline Docker bundle the curator runs locally — a maintainer's reference tool, not part of the deployed site | Accepted |
| [0053](0053-build-in-parallel-deploy-in-turn.md) | Production builds run in parallel for every push; only the upload to Bunny queues, and it stops (grey when overtaken, red when re-run) unless its commit is still the head | Accepted (amended 2026-11-01, 2026-11-04) |
| [0054](0054-cdn-folder-is-frozen-and-rename-is-one-command.md) | A photograph's CDN folder is frozen when it is published (`cdn_folder` column), so a species rename moves nothing on the CDN; one command re-keys a rename | Accepted |
| [0055](0055-key-distribution-and-seasonality-from-records.md) | The key's Distribution and Seasonality answers are derived from the records at build time (ecoregions by point-in-polygon) and ORed into the hand scores; the template drops those 64 columns | Accepted |
| [0056](0056-one-placement-per-genus.md) | The build fails when species of one genus disagree on family, subfamily or tribe, because the browse tree would show the genus twice; a blank cell counts as a value | Accepted |
| [0057](0057-legacy-referral-outreach-report.md) | Legacy-link outreach sources are counted at the initial retired-host 301, with domains and old paths, disclosed exclusions and collection coverage, and a static 30-day report | Accepted |
| [0058](0058-analytics-download-never-blocks-a-deploy.md) | A production build downloads only new or changed analytics files, keeps cached copies when Bunny fails, and opens (or closes) a tracking issue instead of failing the deploy | Accepted |
| [0059](0059-browse-filter-state-is-announced.md) | Browse groups with no records in the chosen place stay visible, greyed with readable contrast, carry hidden "no records in …" text, and a status line says how many species matched | Accepted |
| [0060](0060-storage-replicated-to-new-york.md) | The storage zone is replicated from Los Angeles to New York, after an LA storage failure took the site down on 2026-11-16; a replication region cannot be removed | Accepted |
| [0061](0061-mpg-2025-list-kept-beside-2023.md) | MPG's 2025 list is committed beside the 2023 list, and an advisory report lists where the catalogue differs from it, now that the curator has made MPG the default authority (C-046) | Accepted; decisions 1 and 4 superseded by 0062 |
| [0062](0062-checklist-order-reads-mpg-2025.md) | Checklist order and checklist numbers come from MPG's 2025 list, the 2023 list stays for its MONA numbers and common names, and the difference report uses the checklist's matcher | Accepted |
| [0063](0063-placements-applied-a-genus-at-a-time.md) | MPG's family, subfamily and tribe are applied a whole genus at a time, a genus MPG splits or the curator ruled on is left alone, and the crosswalk may be empty | Accepted |
| [0064](0064-account-keeps-each-specimen-together.md) | A tiled species account keeps each specimen's tiles and photographs together, dorsal before ventral, so a specimen tiled on one side only no longer shows that side first | Accepted |
| [0065](0065-identify-selection-in-the-url.md) | Identify keeps its ticked characters in the URL, each named by its question and state, so a link, a reload or Back shows the same selection | Accepted |
| [0066](0066-view-transitions.md) | Changes on Identify and Browse, and moves between pages, are shown as view transitions, naming only what is on screen, and nothing moves under reduced motion | Accepted |
| [0067](0067-photo-viewer-open-state-lives-in-history.md) | The photo viewer is open exactly when the current history entry says so, so Back closes it, and closing it any other way goes back one entry | Accepted |
| [0068](0068-two-fingers-move-the-map-and-the-plate.md) | On a touch screen one finger scrolls the page and two move the occurrence map or plate viewer, with a hint on a one-finger drag; a mouse behaves as before, and the map has a button back to its records | Accepted |
| [0069](0069-pr-build-checks-internal-links-only.md) | `npm run build` checks internal links only, outside links are left to the weekly report, and the advisory link check in the deploy workflows is removed | Accepted |
