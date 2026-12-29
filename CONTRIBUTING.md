# Contributing

## Prerequisites

- [Node.js 24](https://nodejs.org/) (or use [nvm](https://github.com/nvm-sh/nvm): `nvm use`)
- [lychee](https://lychee.cli.rs/) — required locally for `npm run build:validate-links` (the Docker path includes it automatically)
- [GitHub CLI](https://cli.github.com/) (`gh`), signed in with `gh auth login` — the `main` branch is protected, so every change lands through a pull request. The [maintainer runbooks](_instructions/) end with `gh pr create`.

Or use Docker to skip local tooling (see below).

## Local build

```sh
npm install
npm run build
```

The build runs ~16 steps; the main stages (the full, authoritative order lives in [`package.json`](package.json)):

| Step | Command | What it does |
|------|---------|--------------|
| Data | `npm run build:data` | Validates CSVs, imports to DuckDB, exports per-species Parquet files |
| Client bundle | `npm run build:vite` | Builds the JS and CSS entries (`vite.config.ts`) and the manifest pages load them through |
| HTML | `npm run build:eleventy` | Generates ~700 species pages and all browse/search/glossary pages |
| Parquet copy | `npm run build:copy-parquet` | Publishes per-species Parquet into `_site/`, skipping withheld and unpublished species |
| Search index | `npm run build:pagefind` | Indexes all pages for client-side search |
| Link check | `npm run build:validate-links` | Fails on broken internal links; does not fetch outside links (requires lychee) |
| Page weight | `npm run build:check-weight` | Warns when any page exceeds the size threshold |

Output lands in `_site/`.

The full step ordering lives in [`package.json`](package.json), not in the CI workflows — the workflows just call a script. `build:site` produces and verifies `_site/` (data → HTML → gates → copies → search index → `verify:parquet`); `build` is `build:site` plus a blocking check of internal links, for local and PR use. Deploys run `build:site` only.

A pull request does not check outside links, so open any you add before you commit them. The weekly link-rot workflow reports ones that stay broken ([ADR 0069](docs/adr/0069-pr-build-checks-internal-links-only.md)).

## Docker build

Reproduces the CI environment exactly — no local Node.js or lychee needed.

```sh
# Interactive shell inside the container
docker compose run --rm dev

# Then inside the container:
npm run build
```

The `node_modules` directory is isolated inside the container via an anonymous volume; it will not appear in your working directory.

## Tests

```sh
npm test
```

Tests cover the data pipeline (`scripts/build-data.test.ts`) and Lit components (`src/components/*.test.ts`).

## CI

Workflows on GitHub Actions:

- **`production.yml`** — on push to `main`, builds the site at root `/` (every push builds in parallel), then uploads `_site` additively to the Bunny Storage Zone, one upload at a time ([ADR 0053](docs/adr/0053-build-in-parallel-deploy-in-turn.md); production, <https://moths.pnwinsects.org/>)
- **`staging.yml`** — manual (`workflow_dispatch`) GitHub Pages staging deploy, builds under `/pnwmoths/`
- **`pr-check.yml`** — full build + internal link check on pull requests
- **`analytics.yml`** — nightly (08:00 UTC), pulls the Bunny logs that feed `/analytics/`
- **`link-rot.yml`** — weekly, the only check of external links; keeps one tracking issue ([ADR 0028](docs/adr/0028-link-rot-reporting.md), [ADR 0069](docs/adr/0069-pr-build-checks-internal-links-only.md))
- **`legacy-hostnames.yml`** — daily, checks that the retired `biol.wwu.edu` hostnames still redirect here, and keeps one tracking issue ([ADR 0050](docs/adr/0050-legacy-wwu-hostnames.md))

The last three run on a schedule rather than on pull requests on purpose: each depends on an external service, and an outage there must not turn a contributor's PR red.

**Required secret:** the production deploy needs the repository secret `BUNNY_STORAGE_PASSWORD` (the Bunny `pnwmoths` Storage Zone password), set at GitHub → Settings → Secrets and variables → Actions. Until it exists, the upload step fails (the rest of CI still runs).

### Legacy-link outreach report

The **Sites Linking to Retired WWU URLs** section of
[/analytics/](https://moths.pnwinsects.org/analytics/#legacy-referral-sources)
collects prospective outreach leads ([ADR 0057](docs/adr/0057-legacy-referral-outreach-report.md)).
Review it after about 30 days of collection alongside backlink research. It ranks
external referring domains observed on initial 301 requests to the old moth
hostnames and shows their most-requested old paths, with no JavaScript required.
It is independent of the dashboard year filter.

The report states its 30-calendar-day UTC window, collected dates, and coverage.
Older daily files are unmeasured, not zero traffic. Assets, recognized automation
and scanner probes are excluded; missing and internal referrers are counted
separately. Counts are requests, not verified visitors. Missing/forged referrers,
HTTP links and browser-cached redirects mean the report cannot replace backlink
research. No historical backfill or outreach is performed automatically.

## Project structure

```
data/               CSV source data (species, records, glossary) + plates.json manifest
data/parquet/       Generated per-species Parquet files (build output, gitignored)
scripts/            Build pipeline scripts (build-data.ts, copy-parquet.ts, etc.)
src/
  _data/            Eleventy data files (query DuckDB at build time)
  _includes/        Nunjucks layouts and partials
  components/       Lit web components (map, chart, filter bar, slideshow)
  content/species/  Per-species Markdown prose descriptions (optional, one file per species)
  species/          Species factsheet template
  browse/           Browse and genus listing templates
  search/           Search page
  glossary/         Glossary page
_instructions/      Plain-English maintainer guides
.github/workflows/  CI/CD
```

## Data conventions

- **Species slug:** `(genus + '-' + species).toLowerCase()`, alphanumeric and hyphens only — the canonical key across CSVs and URLs; see [`CONTEXT.md`](CONTEXT.md) / [ADR 0010](docs/adr/0010-slug-foreign-key.md)
- **Parquet path:** `data/parquet/{slug}/records.parquet` → deployed to `_site/species/{slug}/records.parquet`
- **Prose path:** `src/content/species/{slug}.md` — rendered into the factsheet if present
