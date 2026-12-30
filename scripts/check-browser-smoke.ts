// scripts/check-browser-smoke.ts
//
// Post-build gate: serve `_site/` over HTTP and drive it in a real headless
// browser, asserting that the interactive components reach their SECOND frame.
//
// Every other gate in this repo reads bytes. check-html.ts tokenizes markup,
// check-page-weight.ts weighs it, deploy-smoke.ts hashes what the CDN returns.
// A site whose every component rendered once and then froze passes all three,
// which is exactly what shipped for three days in issue #316 / PR #315: Vite 8
// flipped `useDefineForClassFields`, a plain TypeScript field declaration became
// a real class field, and that instance field shadowed the accessor Lit installs
// on the prototype. The setter never ran, so `requestUpdate()` never fired.
//
// `npm test` could not see it. Those tests import the TypeScript sources and
// call exported pure functions; node's type stripping erases an annotation-only
// declaration, so the suite exercised different code than the bundler emitted.
// Nothing threw. Nothing logged. Every map sat on "Loading occurrence data..."
//
// So this check runs the bundle. Each assertion is deliberately about a state
// change the component can only reach by re-rendering — not "did HTML appear"
// but "did the DOM change after the data arrived / after I clicked". Assertions
// read observable DOM (aria-labels, aria-expanded, visible text) rather than
// component internals, so they survive refactors.
//
// It is NOT part of `npm run build`. The build must stay runnable offline and
// without a browser (same reasoning as generate-range-map.ts and
// generate-social-card.ts); CI runs this as its own step after the build.
//
// Run via: npm run smoke:browser        (after `npm run build:site`)
//
// Environment variables:
//   SITE_DIR               — built site to serve (default: _site)
//   SMOKE_BROWSER_CHANNEL  — force one Playwright channel instead of probing
//   SMOKE_TIMEOUT_MS       — per-assertion timeout (default: 15000)
//   SMOKE_SPECIES          — species slug to check (default: the one with the
//                            largest records.parquet, i.e. the most records)

import { createServer, type Server } from 'node:http';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AddressInfo } from 'node:net';
import { parquetReadObjects } from 'hyparquet';
import { chromium, type Browser, type BrowserContextOptions, type CDPSession, type Locator, type Page, type Route } from 'playwright-core';

const SITE_DIR = resolve(process.env['SITE_DIR'] ?? '_site');

/**
 * Per-assertion timeout.
 *
 * Validated rather than passed straight through: a non-numeric value would
 * reach `setDefaultTimeout(NaN)`, which disables the timeout entirely, and the
 * job would then hang until the CI runner's own limit killed it — a typo
 * turning a gate into an outage.
 */
export function parseTimeout(raw: string | undefined, fallback = 15_000): number {
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`SMOKE_TIMEOUT_MS must be a positive number of milliseconds, got ${JSON.stringify(raw)}`);
  }
  return parsed;
}

const TIMEOUT_MS = parseTimeout(process.env['SMOKE_TIMEOUT_MS']);

/**
 * Channels to try, in order, when the caller has not named one.
 *
 * `playwright-core` ships no browser of its own — that is why it is the
 * dependency here rather than `playwright` (see generate-social-card.ts, which
 * launches `channel: 'chrome'` for the same reason). Locally and on the GitHub
 * Actions ubuntu runner alike, `chrome` resolves to the installed Google Chrome
 * and needs no download.
 *
 * `msedge` is the real fallback. `chromium` is NOT a fallback to the runner's
 * system Chromium package: that channel resolves to Playwright's own bundled
 * build, which playwright-core never downloads by design, so it fails wherever
 * Chrome is absent too. It is kept only for a developer who happens to have run
 * `playwright install`, and must not be mistaken for redundancy in CI.
 */
const DEFAULT_CHANNELS = ['chrome', 'msedge', 'chromium'];

// ---------------------------------------------------------------------------
// Pure helpers (exported for unit testing without a browser)
// ---------------------------------------------------------------------------

export const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.csv': 'text/csv; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  // hyparquet fetches the whole file and slices it in memory (see
  // parquet-cache.ts — no range requests), so the type only has to be one the
  // browser will not try to sniff or transform.
  '.parquet': 'application/octet-stream',
};

export function contentTypeFor(filePath: string): string {
  return MIME_TYPES[extname(filePath).toLowerCase()] ?? 'application/octet-stream';
}

/**
 * Map a request path onto a file inside `siteDir`, or null for 404.
 *
 * Directory requests resolve to `index.html`, matching how both Bunny and
 * GitHub Pages serve the built tree. Paths that escape `siteDir` resolve to
 * null rather than throwing: this server only ever faces our own pages, but a
 * traversal that silently succeeded would make the check's results meaningless.
 */
export function resolveRequestPath(urlPath: string, siteDir: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath.split('?')[0]!.split('#')[0]!);
  } catch {
    return null; // malformed percent-encoding
  }
  if (decoded.includes('\0')) return null;

  const root = resolve(siteDir);
  const candidate = resolve(root, `.${decoded.startsWith('/') ? decoded : `/${decoded}`}`);
  if (candidate !== root && !candidate.startsWith(root + sep)) return null;

  if (!existsSync(candidate)) return null;
  if (statSync(candidate).isDirectory()) {
    const index = join(candidate, 'index.html');
    return existsSync(index) ? index : null;
  }
  return candidate;
}

/**
 * The species whose `records.parquet` is largest, i.e. the one with the most
 * occurrence records.
 *
 * Deliberately derived from the build rather than hard-coded. A pinned slug
 * would be a curation hostage — species get merged, renamed and gated — and
 * "most records" guarantees the map has markers to plot, so a zero count is a
 * real failure rather than an accident of which species we picked.
 */
export function pickSpeciesSlug(siteDir: string): string {
  const speciesDir = join(siteDir, 'species');
  if (!existsSync(speciesDir)) {
    throw new Error(`no species/ directory in ${siteDir} — run the build first`);
  }
  let best: { slug: string; size: number } | null = null;
  for (const entry of readdirSync(speciesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const parquet = join(speciesDir, entry.name, 'records.parquet');
    if (!existsSync(parquet)) continue;
    const { size } = statSync(parquet);
    // Ties break alphabetically so the choice is stable across machines.
    if (!best || size > best.size || (size === best.size && entry.name < best.slug)) {
      best = { slug: entry.name, size };
    }
  }
  if (!best) throw new Error(`no species/*/records.parquet found under ${siteDir}`);
  return best.slug;
}

/**
 * The species with the most occurrence records that the map plots and that have no year,
 * for the check that clearing the filters brings them back. Derived from the build for the
 * same reason as `pickSpeciesSlug`.
 */
export async function pickUndatedSpeciesSlug(siteDir: string): Promise<string> {
  const speciesDir = join(siteDir, 'species');
  let best: { slug: string; undated: number } | null = null;
  // Sorted, so that ties break alphabetically and the choice is stable across machines.
  for (const name of readdirSync(speciesDir).sort()) {
    const parquet = join(speciesDir, name, 'records.parquet');
    if (!existsSync(parquet)) continue;
    const records = await parquetReadObjects({
      file: new Uint8Array(readFileSync(parquet)).buffer,
      columns: ['year', 'latitude', 'longitude'],
    });
    const undated = records.filter((r) => r['year'] == null && r['latitude'] != null && r['longitude'] != null).length;
    if (undated > (best?.undated ?? 0)) best = { slug: name, undated };
  }
  if (!best) throw new Error(`no species under ${siteDir} has a plotted record with no year`);
  return best.slug;
}

/**
 * The species whose built page marks the most glossary terms, so that the tooltip checks
 * have terms at various places along a line. Derived from the build for the same reason
 * as `pickSpeciesSlug`: an account can be rewritten or its species renamed.
 */
export function pickGlossarySlug(siteDir: string): string {
  const speciesDir = join(siteDir, 'species');
  let best: { slug: string; terms: number } | null = null;
  for (const entry of readdirSync(speciesDir, { withFileTypes: true })) {
    const page = join(speciesDir, entry.name, 'index.html');
    if (!existsSync(page)) continue;
    const terms = readFileSync(page, 'utf-8').split('class="glossary-term"').length - 1;
    // Ties break alphabetically so the choice is stable across machines.
    if (!best || terms > best.terms || (terms === best.terms && entry.name < best.slug)) {
      best = { slug: entry.name, terms };
    }
  }
  if (!best || best.terms < 2) throw new Error(`no species page under ${siteDir} marks two glossary terms`);
  return best.slug;
}

interface SlideshowPage {
  slug: string;
  /** Whether the page offers the deep-zoom viewer. */
  highRes: boolean;
  /** One entry for each photograph, in page order: whether it is tiled for deep zoom. */
  tiled: boolean[];
}

/**
 * What each built species page puts in its slideshow. A figure with no `<img>` is the
 * "No photos on file" notice and is not counted as a photograph.
 */
function readSlideshowPages(siteDir: string): SlideshowPage[] {
  const speciesDir = join(siteDir, 'species');
  if (!existsSync(speciesDir)) {
    throw new Error(`no species/ directory in ${siteDir} — run the build first`);
  }
  const pages: SlideshowPage[] = [];
  for (const entry of readdirSync(speciesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const page = join(speciesDir, entry.name, 'index.html');
    if (!existsSync(page)) continue;
    const slideshow = /<pnwm-image-slideshow(?=[\s>])([^>]*)>([\s\S]*?)<\/pnwm-image-slideshow>/.exec(
      readFileSync(page, 'utf8'),
    );
    if (!slideshow) continue;
    const images = slideshow[2]!.match(/<figure[^>]*>\s*<img\b[^>]*>/g) ?? [];
    pages.push({
      slug: entry.name,
      highRes: /\shigh-res-available(?=[\s=]|$)/.test(slideshow[1]!),
      tiled: images.map((img) => /\sdata-tiles-path="[^"]/.test(img)),
    });
  }
  return pages;
}

/** The page with the highest score above zero. Ties break alphabetically, so the choice is stable across machines. */
function highestScoring(pages: SlideshowPage[], score: (page: SlideshowPage) => number): string | null {
  let best: { slug: string; score: number } | null = null;
  for (const page of pages) {
    const value = score(page);
    if (value <= 0) continue;
    if (!best || value > best.score || (value === best.score && page.slug < best.slug)) {
      best = { slug: page.slug, score: value };
    }
  }
  return best?.slug ?? null;
}

/**
 * The species whose built page has the most photographs in its slideshow, for the check that
 * needs a thumbnail strip: `pickSpeciesSlug` counts records, so its species may have only one.
 */
export function pickSlideshowSpeciesSlug(siteDir: string): string {
  const slug = highestScoring(readSlideshowPages(siteDir), ({ tiled }) => (tiled.length < 2 ? 0 : tiled.length));
  if (!slug) throw new Error(`no species page with two or more slideshow photographs under ${siteDir}`);
  return slug;
}

/**
 * The species with the most deep-zoom photographs, among those whose slideshow starts with
 * two of them, so that the check can open the deep-zoom viewer and step to a second one.
 * Derived from the build for the same reason as `pickSpeciesSlug`.
 */
export function pickDeepZoomSpeciesSlug(siteDir: string): string {
  const slug = highestScoring(readSlideshowPages(siteDir), ({ highRes, tiled }) =>
    highRes && tiled[0] && tiled[1] ? tiled.filter(Boolean).length : 0,
  );
  if (!slug) throw new Error(`no species page under ${siteDir} starts with two deep-zoom photographs`);
  return slug;
}

/**
 * The species with the most photographs among those with none tiled for deep zoom, for the
 * check that such a page still opens a photograph as a plain image.
 */
export function pickPlainPhotoSpeciesSlug(siteDir: string): string {
  const slug = highestScoring(readSlideshowPages(siteDir), ({ highRes, tiled }) => (highRes ? 0 : tiled.length));
  if (!slug) throw new Error(`no species page under ${siteDir} has photographs but no deep-zoom ones`);
  return slug;
}

/**
 * Pull the plotted-record count out of the occurrence map's aria-label.
 *
 * The label is the component's own summary of what it drew ("… : 42 records
 * plotted."), which makes it both the accessible name and the only place the
 * marker count is observable from outside. Returns null if the label is not of
 * that shape — the caller reports that as a failure rather than a zero.
 */
export function parsePlottedCount(ariaLabel: string): number | null {
  const match = /([\d,]+)\s+records?\s+plotted/.exec(ariaLabel);
  if (!match) return null;
  return Number(match[1]!.replace(/,/g, ''));
}

/**
 * Pull the species count out of the Identify results grid's count line.
 *
 * Both phrasings come from buildCountText() in key-results-grid.ts:
 * "Showing all 1,190 species" before any selection, "37 species match" after.
 */
export function parseResultCount(text: string): number | null {
  const match = /([\d,]+)\s+species/.exec(text);
  if (!match) return null;
  return Number(match[1]!.replace(/,/g, ''));
}

// ---------------------------------------------------------------------------
// Static server
// ---------------------------------------------------------------------------

interface Served {
  origin: string;
  close: () => Promise<void>;
}

/**
 * Serve `siteDir` on an ephemeral loopback port.
 *
 * This is a test fixture, not runtime infrastructure — the site itself stays
 * static with no server (ADR 0001). It exists because `file://` URLs cannot
 * fetch the Parquet and JSON the components load, so there is no way to
 * exercise them without an origin.
 */
export function serveSite(siteDir: string): Promise<Served> {
  const server: Server = createServer((req, res) => {
    const filePath = req.url ? resolveRequestPath(req.url, siteDir) : null;
    if (!filePath) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': contentTypeFor(filePath) });
    res.end(readFileSync(filePath));
  });

  return new Promise<Served>((resolvePromise, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address() as AddressInfo;
      resolvePromise({
        origin: `http://127.0.0.1:${address.port}`,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

// ---------------------------------------------------------------------------
// Browser
// ---------------------------------------------------------------------------

async function launchBrowser(): Promise<Browser> {
  const forced = process.env['SMOKE_BROWSER_CHANNEL'];
  const channels = forced ? [forced] : DEFAULT_CHANNELS;
  // The sandbox needs user namespaces that CI containers routinely withhold;
  // on a developer machine it stays on.
  const args = process.env['CI'] ? ['--no-sandbox'] : [];
  const failures: string[] = [];
  for (const channel of channels) {
    try {
      return await chromium.launch({ channel, args });
    } catch (err) {
      failures.push(`  ${channel}: ${err instanceof Error ? err.message.split('\n')[0] : String(err)}`);
    }
  }
  throw new Error(
    `no usable browser. playwright-core bundles none by design; it drives an ` +
      `already-installed one.\nTried:\n${failures.join('\n')}\n` +
      `Install Google Chrome, or set SMOKE_BROWSER_CHANNEL to a channel you have.`,
  );
}

/**
 * True for the one error a page may throw here without failing its check: Chrome
 * cancelling a fade from one page to the next (ADR 0066).
 *
 * Chrome sometimes decides, as the next page loads, that it will not take part in the
 * transition, and then rejects a promise of its own that no script can reach: catching
 * every promise of the transition in `pageswap` and `pagereveal` listeners that run
 * before any other script does not stop it. It came and went with timing in the fixture
 * (letting every request through threw it; blocking only the CDN did not), and the
 * reader loses only the fade. Matched on Chrome's own wording, so any other error still
 * fails the check, including the same-page transitions' own, which the page handles.
 */
export function isCancelledPageFade(err: Error): boolean {
  return /ViewTransition opt-in disabled/.test(err.message);
}

/**
 * Open a page that can reach the fixture server and nothing else.
 *
 * Two different kinds of request are blocked here, and conflating them is a
 * mistake: OpenStreetMap tiles and Google Fonts are genuinely third-party, but
 * the photos and deep-zoom tiles are NOT. `CDN_BASE_URL` and `SITE_ORIGIN` in
 * eleventy.config.ts are the same host, so in production those are same-origin
 * requests for the site's own assets. They are blocked here only because the
 * fixture serves `_site/` from loopback while the built pages carry absolute
 * production URLs.
 *
 * Blocking both keeps the check hermetic and fast, and forces the assertions
 * onto what the components compute rather than what they download — a map
 * still reports the markers it plotted with no basemap under it.
 *
 * The cost is a fidelity gap worth stating: every page under test runs with its
 * images broken, a state production never has. No assertion here may depend on
 * a CDN image having loaded. The deep-zoom check is the nearest to that limit:
 * it requires that the viewer is constructed and not that tiles load (ADR 0035,
 * amendment of 2026-12-29). The deep-zoom checks do answer one kind of CDN
 * request themselves, a tile set's `.dzi` description. If a check ever needs other
 * bytes, the fix is likewise to FULFIL the request from local ones rather than to
 * allow real network — same-origin makes that a path mapping, not an origin
 * override.
 */
async function openPage(
  browser: Browser,
  origin: string,
  context?: BrowserContextOptions,
): Promise<{ page: Page; errors: Error[] }> {
  const page = await browser.newPage(context);
  page.setDefaultTimeout(TIMEOUT_MS);
  const errors: Error[] = [];
  page.on('pageerror', (err) => { if (!isCancelledPageFade(err)) errors.push(err); });
  await page.route('**/*', (route) => {
    if (route.request().url().startsWith(origin)) return route.continue();
    return route.abort();
  });
  return { page, errors };
}

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

interface CheckContext {
  page: Page;
  origin: string;
  slug: string;
}

interface Check {
  name: string;
  /** Options for the check's browser context, such as a phone's touch screen. */
  context?: BrowserContextOptions;
  run: (ctx: CheckContext) => Promise<void>;
}

/** The terms whose definitions are open, for a failure message that says which. */
async function openTerms(page: Page): Promise<string[]> {
  return (await page.evaluate(
    `[...document.querySelectorAll('.glossary-popover:popover-open')].map((popover) =>
      document.querySelector('[aria-describedby="' + popover.id + '"]').textContent)`,
  )) as string[];
}

/** Thrown by a check to report a specific, actionable failure. */
class SmokeFailure extends Error {}

// The predicates below are serialized and evaluated inside the page, so their
// argument is a real DOM element — but this file typechecks under
// tsconfig.node.json, which has no DOM lib and should not gain one for a few
// callbacks. Structural types state exactly what each predicate touches.
interface HasAttributes {
  getAttribute(name: string): string | null;
}
interface HasTextContent {
  textContent: string | null;
}
interface LoadedImage {
  complete: boolean;
  naturalWidth: number;
}
interface Box {
  getBoundingClientRect(): { top: number; left: number; right: number };
}
interface Thumbnail extends Box {
  click(): void;
  parentElement: Box & { children: Iterable<{ style: { width: string } }> };
}

function fail(message: string): never {
  throw new SmokeFailure(message);
}

/**
 * A Deep Zoom description of a small photograph. The deep-zoom checks answer every `.dzi`
 * request with it, so that the viewer can open a tile set; the tiles stay blocked.
 */
const TILE_DESCRIPTION = `<?xml version="1.0" encoding="UTF-8"?>
<Image xmlns="http://schemas.microsoft.com/deepzoom/2008" Format="webp" Overlap="0" TileSize="256">
  <Size Width="1000" Height="800"/>
</Image>`;

/** Answer one `.dzi` request with `TILE_DESCRIPTION`. The page reads it from another origin. */
function fulfillDescription(route: Route): Promise<void> {
  return route.fulfill({
    contentType: 'application/xml',
    headers: { 'access-control-allow-origin': '*' },
    body: TILE_DESCRIPTION,
  });
}

/**
 * What the two deep-zoom checks share: the species factsheet with the most deep-zoom
 * photographs, and ways to wait for what its viewer asks for and shows.
 */
async function openDeepZoomSpecies(page: Page, origin: string) {
  const requested: string[] = [];
  page.on('request', (request) => requested.push(request.url()));

  const slug = pickDeepZoomSpeciesSlug(SITE_DIR);
  await page.goto(`${origin}/species/${slug}/`, { waitUntil: 'load' });
  const slideshow = page.locator('pnwm-image-slideshow');
  const container = slideshow.locator('#osd-viewer .openseadragon-container');
  const cdn = await slideshow.getAttribute('cdn-base-url');
  const figures = slideshow.locator(':scope > figure > img');
  const descriptor = async (nth: number): Promise<string> =>
    new URL(`${cdn}/${await figures.nth(nth).getAttribute('data-tiles-path')}.dzi`).href;
  // `since` is `requested.length` as it was before the action under test: the same
  // photograph is opened more than once, and requests from an earlier time must not count.
  const waitForRequest = async (
    since: number,
    matches: (url: string) => boolean,
    failure: string,
  ): Promise<void> => {
    const deadline = Date.now() + TIMEOUT_MS;
    while (!requested.slice(since).some(matches)) {
      if (Date.now() > deadline) {
        const asked = requested.slice(since).filter((r) => r.endsWith('.dzi'));
        fail(`${failure}\n      It asked for: ${JSON.stringify(asked)}`);
      }
      await page.waitForTimeout(50);
    }
  };

  return {
    requested,
    slug,
    slideshow,
    trigger: slideshow.locator('.slide-trigger'),
    container,
    figures,
    descriptor,
    expectCanvas: async (when: string): Promise<void> => {
      try {
        await container.locator('.openseadragon-canvas canvas').waitFor({ state: 'visible' });
      } catch {
        fail(`${when}, the viewer holds no OpenSeadragon canvas: the deep-zoom viewer was not constructed.`);
      }
    },
    expectRequest: (url: string, since: number, when: string): Promise<void> =>
      waitForRequest(since, (r) => r === url, `${when}, the viewer never asked for ${url}.`),
    // A viewer asks for tiles only once it has opened the tile set.
    expectOpened: async (nth: number, since: number, when: string): Promise<void> => {
      const tiles = (await descriptor(nth)).replace(/\.dzi$/, '_files/');
      await waitForRequest(since, (r) => r.startsWith(tiles), `${when}, the viewer never opened photograph ${nth + 1}.`);
    },
  };
}

/**
 * Click a disclosure button and require that it reports itself open.
 *
 * The two failure modes read very differently and both matter: the button never
 * became clickable (the disclosure ABOVE it never opened), or it was clicked and
 * `aria-expanded` stayed `false` (this component is not re-rendering).
 */
async function clickDisclosure(button: Locator, description: string): Promise<void> {
  try {
    await button.click();
  } catch {
    fail(
      `could not click ${description} — it is in the DOM but never became visible,\n` +
        `      which means the disclosure containing it never opened.`,
    );
  }
  try {
    await button.waitFor({ state: 'visible' });
    const handle = await button.elementHandle();
    await button.page().waitForFunction((el: HasAttributes) => el.getAttribute('aria-expanded') === 'true', handle);
  } catch {
    fail(`clicking ${description} did not flip its aria-expanded to "true"; it is not re-rendering.`);
  }
}

export const CHECKS: Check[] = [
  {
    // The direct PR #315 regression. Reaching this state requires the async
    // Parquet load to resolve AND `_loading = false` to go through Lit's
    // accessor: a shadowed field leaves the component on its loading frame
    // forever, with no error anywhere.
    name: 'species factsheet: occurrence map plots records',
    async run({ page, origin, slug }) {
      await page.goto(`${origin}/species/${slug}/`, { waitUntil: 'domcontentloaded' });

      const region = page.locator('pnwm-occurrence-map [role="region"]');
      try {
        await region.waitFor({ state: 'attached' });
      } catch {
        // Short timeout for the diagnostic read: if the component is missing
        // entirely (a bad SMOKE_SPECIES landing on the 404 page) the default
        // would burn a second full timeout before reporting an empty string.
        const stuck = await page
          .locator('pnwm-occurrence-map')
          .innerText({ timeout: 2_000 })
          .catch(() => '');
        fail(
          `the occurrence map never rendered its map region.\n` +
            `      It still reads: ${JSON.stringify(stuck.trim().slice(0, 80))}\n` +
            `      A component stuck on its first frame is the PR #315 signature — check that\n` +
            `      every Lit reactive field is declared with \`declare\` and that both tsconfigs\n` +
            `      still set "useDefineForClassFields": false.`,
        );
      }

      const label = (await region.getAttribute('aria-label')) ?? '';
      const plotted = parsePlottedCount(label);
      if (plotted === null) {
        fail(`occurrence map aria-label is not of the expected shape: ${JSON.stringify(label)}`);
      }
      if (plotted === 0) {
        fail(
          `occurrence map plotted 0 records for ${slug}, which was chosen for having the\n` +
            `      most records on the site. The Parquet load or the coordinate columns are broken.`,
        );
      }
      // Count the markers Leaflet actually drew and require the number to MATCH
      // the label, rather than merely being non-zero.
      //
      // Each record becomes an `L.circleMarker`, which Leaflet's SVG renderer
      // emits as `path.leaflet-interactive`. The region mask polygon is
      // `interactive: false`, so it carries no such class and is not counted.
      //
      // Do NOT reach for `.leaflet-marker-pane` here: Leaflet creates that pane
      // unconditionally at map init and circle markers do not live in it, so a
      // presence check on the pane is true whenever a map exists at all — an
      // assertion that cannot fail. Counting and comparing is what makes this
      // catch a renderer regression, or someone enabling `preferCanvas` (which
      // draws no path elements at all).
      const markers = await page.locator('pnwm-occurrence-map path.leaflet-interactive').count();
      if (markers !== plotted) {
        fail(
          `the map's aria-label claims ${plotted} records plotted, but Leaflet drew ${markers}\n` +
            `      marker path(s). The label and the rendered layer disagree.`,
        );
      }
    },
  },
  {
    // The map adds its "no records" message to an element Lit does not redraw, so the
    // message stays until the component takes it away again (#499).
    name: 'species factsheet: the map says no records match only while none do',
    async run({ page, origin, slug }) {
      await page.goto(`${origin}/species/${slug}/`, { waitUntil: 'domcontentloaded' });

      const map = page.locator('pnwm-occurrence-map [role="region"]');
      const markers = map.locator('path.leaflet-interactive');
      const message = map.locator('.pnwm-map-empty');
      const button = map.getByRole('button', { name: 'Return to all records' });
      await markers.first().waitFor({ state: 'attached' });
      if ((await message.count()) !== 0) fail('the map opened saying that no records match.');

      // No record of this species lies this high, and narrowing the range hides the
      // records with no elevation.
      const filters = page.locator('pnwm-filter-bar');
      await filters.getByLabel('Minimum elevation in feet').fill('15000');
      try {
        await message.waitFor({ state: 'visible' });
      } catch {
        fail('the filters match no record, but the map does not say so.');
      }
      if ((await markers.count()) !== 0) fail('the map says no records match, but still draws markers.');
      if ((await button.count()) !== 0) fail('the map offers "Return to all records" with none to return to.');

      await filters.getByRole('button', { name: 'Clear filters' }).click();
      await markers.first().waitFor({ state: 'attached' });
      try {
        await message.waitFor({ state: 'detached' });
      } catch {
        fail(
          `the filters were cleared and ${await markers.count()} markers came back, but the map still says\n` +
            `      ${JSON.stringify((await message.allInnerTexts()).join(' '))}`,
        );
      }
      const plotted = parsePlottedCount((await map.getAttribute('aria-label')) ?? '');
      if (plotted !== (await markers.count())) {
        fail(`after clearing the filters the label claims ${plotted} records, but Leaflet drew ${await markers.count()}.`);
      }
      if ((await button.count()) !== 1) fail('the records came back without the "Return to all records" button.');
    },
  },
  {
    // The page opens with no filter applied. Sliders left at their ends must apply none
    // either, or the records with no year are gone after the first change (#505).
    name: 'species factsheet: "Clear filters" brings back the records with no year',
    async run({ page, origin }) {
      const slug = await pickUndatedSpeciesSlug(SITE_DIR);
      await page.goto(`${origin}/species/${slug}/`, { waitUntil: 'domcontentloaded' });

      const map = page.locator('pnwm-occurrence-map [role="region"]');
      await map.locator('path.leaflet-interactive').first().waitFor({ state: 'attached' });
      const plottedCount = async (): Promise<number> => {
        const label = (await map.getAttribute('aria-label')) ?? '';
        const count = parsePlottedCount(label);
        if (count === null) fail(`occurrence map aria-label is not of the expected shape: ${JSON.stringify(label)}`);
        return count;
      };
      /** Do something to the filters, and wait for the map's label to change. */
      const relabel = async (change: () => Promise<void>, description: string): Promise<number> => {
        const before = (await map.getAttribute('aria-label')) ?? '';
        await change();
        try {
          await page
            .locator(`pnwm-occurrence-map [role="region"]:not([aria-label=${JSON.stringify(before)}])`)
            .waitFor({ state: 'attached' });
        } catch {
          fail(`${description} did not change how many records the map says it plots for ${slug}.`);
        }
        return plottedCount();
      };

      const opened = await plottedCount();
      const filters = page.locator('pnwm-filter-bar');
      const minimum = filters.getByLabel('Minimum year');
      const thisYear = (await minimum.getAttribute('max')) ?? '';
      await relabel(() => minimum.fill(thisYear), 'raising the minimum year to this year');
      const cleared = await relabel(
        () => filters.getByRole('button', { name: 'Clear filters' }).click(),
        '"Clear filters"',
      );
      if (cleared !== opened) {
        fail(`${slug} opened with ${opened} records plotted, but shows ${cleared} after "Clear filters".`);
      }
    },
  },
  {
    // Browse's disclosure state is the purest re-render test on the site: the
    // click handler only mutates a Set and calls requestUpdate(), with no data
    // fetch anywhere in the path.
    //
    // Note what this does NOT prove. The taxonomy tree is parsed synchronously
    // from an inline `#taxon-data` script in connectedCallback, before the first
    // render, so a completely frozen component still shows every family row
    // collapsed. Only the toggle below can tell a frozen component from a
    // healthy one. (species-states.json / species-districts.json are fetched
    // too, but they feed the filter dropdowns, which this check never touches.)
    name: 'browse: expanding a family reveals its children',
    async run({ page, origin }) {
      await page.goto(`${origin}/browse/`, { waitUntil: 'domcontentloaded' });

      const family = page.locator('pnwm-taxon-browser .pnwm-tb-family-row').first();
      const toggle = family.locator('h2 button').first();
      try {
        await toggle.waitFor({ state: 'visible' });
      } catch {
        fail(
          `the taxon browser rendered no family rows at all. The tree is parsed from the\n` +
            `      inline #taxon-data script during connectedCallback, so this is a missing or\n` +
            `      malformed payload in the built page — not a reactivity failure.`,
        );
      }

      if ((await toggle.getAttribute('aria-expanded')) !== 'false') {
        fail(`the first family started expanded; this check needs a collapsed one to toggle.`);
      }

      const children = family.locator('div[hidden]').first();
      await children.waitFor({ state: 'attached' });

      await toggle.click();

      try {
        await page.waitForFunction(
          (el: HasAttributes) => el.getAttribute('aria-expanded') === 'true',
          await toggle.elementHandle(),
        );
      } catch {
        fail(
          `clicking a family heading did not flip aria-expanded to "true".\n` +
            `      The click handler mutates _expandedFamilies and calls requestUpdate(); if the\n` +
            `      DOM did not follow, the component is not re-rendering.`,
        );
      }

      // aria-expanded is what the component says; `hidden` coming off the child
      // container is the render actually happening.
      const revealed = await family.locator('.pnwm-tb-subfamily-row, .pnwm-tb-genus-row').first().isVisible().catch(() => false);
      if (!revealed) {
        fail(`aria-expanded flipped to "true" but no child taxon became visible.`);
      }
    },
  },
  {
    // The only path that crosses a component boundary: pnwm-identify recomputes
    // its matches and passes them down to <key-results-grid> as properties. A
    // shadowed field on EITHER component leaves the count line stuck.
    name: 'identify: selecting a character narrows the results',
    async run({ page, origin }) {
      await page.goto(`${origin}/identify/`, { waitUntil: 'domcontentloaded' });

      const count = page.locator('key-results-grid .pnwm-krg-count');
      try {
        await count.waitFor({ state: 'visible' });
      } catch {
        fail(
          `the Identify results grid never rendered its count line. pnwm-identify fetches\n` +
            `      key-matrix.json and re-renders on resolve.`,
        );
      }

      // Tie the opening count to the matrix the server actually served.
      //
      // Without this the check passes with key-matrix.json DELETED, which was
      // verified, not theorised. The opening count line is rendered on the FIRST
      // frame from constructor fallbacks — `key-results-grid`'s `totalCount`
      // defaults to 1190 and `pnwm-identify` renders
      // `this._keyMatrix?.meta.matchedSpecies ?? 1190` — so "Showing all 1,190
      // species" appears whether or not the fetch ever resolved. pnwm-identify
      // soft-degrades on a failed or schema-invalid fetch (console.error only),
      // and then dispatches a placeholder `{count: 0, hasSelection: true}`,
      // which renders "0 species match" and satisfies a naive narrowing test.
      // Comparing against `meta.matchedSpecies` is what distinguishes loaded
      // data from the fallback — they are deliberately different numbers.
      const matrixRes = await page.request.get(`${origin}/key-matrix.json`);
      if (!matrixRes.ok()) {
        fail(`the build serves no key-matrix.json (${matrixRes.status()}); Identify has no data.`);
      }
      const expectedTotal = (await matrixRes.json())?.meta?.matchedSpecies;
      if (typeof expectedTotal !== 'number') {
        fail(`key-matrix.json has no numeric meta.matchedSpecies to check the page against.`);
      }

      // WAIT for the loaded count rather than reading the line once. The fallback
      // is on screen until the matrix arrives, and reading it the moment the line
      // became visible failed on a machine where the page drew ~500 ms before the
      // fetch resolved, with nothing wrong. A fetch that never resolves leaves the
      // fallback in place, so this still fails, after TIMEOUT_MS.
      try {
        await page.waitForFunction(
          ([el, total]: [HasTextContent, number]) => {
            const match = /([\d,]+)\s+species/.exec(el.textContent ?? '');
            return match !== null && Number(match[1]!.replace(/,/g, '')) === total;
          },
          [await count.elementHandle(), expectedTotal] as const,
        );
      } catch {
        const shown = parseResultCount((await count.innerText()).trim());
        if (shown === null || shown === 0) {
          fail(`Identify opened with an unusable species count: ${JSON.stringify(await count.innerText())}`);
        }
        fail(
          `Identify still shows ${shown} species after ${TIMEOUT_MS} ms, but key-matrix.json declares\n` +
            `      ${expectedTotal}. The page is rendering its hard-coded fallback. Either the matrix\n` +
            `      fetch failed or its schema was rejected (both only console.error), or the component\n` +
            `      is frozen and never re-rendered with the data it did receive.`,
        );
      }
      const before = expectedTotal;

      // Walk down the disclosure chain — category, then question — because the
      // checkboxes live inside `hidden` containers until both are open. Each
      // step is reported on its own: a frozen component leaves the NEXT
      // control present in the DOM but never visible, and Playwright's default
      // report for that is a page of retry log rather than the one fact that
      // matters.
      //
      // Everything below the category is scoped INSIDE it. Unscoped, a
      // `fieldset legend button` could resolve into a still-collapsed later
      // category if the first one's questions were all contingent-hidden — a
      // spurious failure the day curation reorders the key.
      const category = page.locator('pnwm-identify .pnwm-kfp-category').first();
      await clickDisclosure(category.locator('h2 button').first(), 'a character category heading');
      await clickDisclosure(
        category.locator('fieldset legend button').first(),
        'a question heading inside the expanded category',
      );

      const checkbox = category.locator('fieldset input[type="checkbox"]').first();
      try {
        await checkbox.waitFor({ state: 'visible' });
      } catch {
        fail(`expanding a category and a question revealed no character checkboxes.`);
      }
      await checkbox.check();

      try {
        // Looked up afresh on every poll rather than held as a handle: the grid draws a
        // new count line when it leaves its at-rest state, and with view transitions on
        // (ADR 0066) that happens a frame after the click, so a handle taken now would
        // still point at the old, discarded one.
        await page.waitForFunction(
          `/species match/.test(document.querySelector('key-results-grid .pnwm-krg-count')?.textContent ?? '')`,
        );
      } catch {
        fail(
          `selecting a character did not change the results count. It still reads\n` +
            `      ${JSON.stringify((await count.innerText()).trim())}.\n` +
            `      This is the cross-component path: pnwm-identify recomputes matches and sets\n` +
            `      them on <key-results-grid> as properties.`,
        );
      }

      const after = parseResultCount((await count.innerText()).trim());
      if (after === null) {
        fail(`results count became unparseable: ${JSON.stringify(await count.innerText())}`);
      }
      // Strictly fewer, and strictly more than none. `after === 0` is the exact
      // shape the placeholder dispatch produces when the matrix never loaded.
      if (after === 0) {
        fail(
          `selecting a character matched 0 species. Either computeMatching is broken or the\n` +
            `      key matrix never loaded and this is the placeholder {count: 0} dispatch.`,
        );
      }
      if (after >= before) {
        fail(`selecting a character did not narrow the results: ${before} -> ${after}.`);
      }

      // The count line is a string; the cards are the render. Requiring them to
      // agree means a grid that stopped re-rendering its results cannot hide
      // behind a correct-looking number.
      const cards = await page.locator('key-results-grid a.pnwm-krg-card').count();
      if (cards !== after) {
        fail(`the results count says ${after} species match but the grid rendered ${cards} card(s).`);
      }
    },
  },
  {
    // #205 (WCAG 1.3.1): a state filter used to fade non-matching groups and do nothing else,
    // so a screen reader read every group as an equally good result. Greyed-out groups now
    // carry hidden text in their heading's name, and a status line says how much matched.
    name: 'browse: a state filter tells screen readers which groups have no records',
    async run({ page, origin }) {
      await page.goto(`${origin}/browse/`, { waitUntil: 'load' });
      const state = page.locator('#pnwm-tb-state-filter');
      await page.waitForFunction((el: HasAttributes) => el.getAttribute('disabled') === null, await state.elementHandle());
      await state.selectOption('WA');

      const summary = page.locator('.pnwm-tb-summary[role="status"]');
      try {
        await page.waitForFunction(
          (el: HasTextContent) => /species have records in Washington/.test(el.textContent ?? ''),
          await summary.elementHandle(),
        );
      } catch {
        fail(`choosing Washington did not fill the status line; it reads ${JSON.stringify(await summary.innerText())}.`);
      }

      const muted = page.locator('.pnwm-tb-muted > :is(h2, h3, h4, h5, h6) > button');
      const mutedCount = await muted.count();
      if (mutedCount === 0) {
        fail('choosing Washington greyed out no groups, so this check cannot tell whether they are announced.');
      }
      const unnamed: string[] = [];
      for (let i = 0; i < mutedCount; i++) {
        const text = (await muted.nth(i).textContent()) ?? '';
        if (!text.includes('no records in Washington')) unnamed.push(text.trim());
      }
      if (unnamed.length > 0) {
        fail(
          `${unnamed.length} of ${mutedCount} greyed-out group(s) lack the hidden "no records in Washington" ` +
            `text, e.g. ${JSON.stringify(unnamed.slice(0, 3))}.`,
        );
      }
    },
  },
  {
    // #207: the header search follows the APG combobox pattern. ArrowDown must highlight a
    // result without moving focus out of the input, and Enter must open the highlighted one.
    // Pagefind builds its index after Eleventy, so this also proves the index loads.
    name: 'search: the arrow keys move through results and Enter opens one',
    async run({ page, origin }) {
      await page.goto(`${origin}/`, { waitUntil: 'load' });
      // Pagefind loads after the page does; typing before then searches nothing.
      try {
        await page.locator('#site-search[data-ready="true"]').waitFor({ state: 'attached' });
      } catch {
        fail('the search box never became ready: Pagefind did not load.');
      }
      const input = page.locator('.site-search-input');
      await input.fill('acronicta');
      const option = page.locator('#site-search-listbox [role="option"]');
      try {
        await option.first().waitFor({ state: 'visible' });
      } catch {
        fail('typing "acronicta" showed no results. Either Pagefind did not load or the listbox stayed empty.');
      }
      if ((await input.getAttribute('aria-expanded')) !== 'true') {
        fail('the results are showing but the input still says aria-expanded="false".');
      }

      await input.press('ArrowDown');
      await input.press('ArrowDown');
      const second = option.nth(1);
      const secondId = await second.getAttribute('id');
      if ((await input.getAttribute('aria-activedescendant')) !== secondId) {
        fail(`two ArrowDowns should highlight the second result (${secondId}); aria-activedescendant is ` +
          `${JSON.stringify(await input.getAttribute('aria-activedescendant'))}.`);
      }
      if ((await second.getAttribute('aria-selected')) !== 'true') {
        fail('the highlighted result is not marked aria-selected="true".');
      }
      if (!(await page.evaluate("document.activeElement === document.querySelector('.site-search-input')"))) {
        fail('the arrow keys moved focus out of the input; in a combobox focus stays put.');
      }

      const href = await second.getAttribute('href');
      await Promise.all([page.waitForURL((url) => url.pathname === href), input.press('Enter')]);
    },
  },
  {
    // #482 (ADR 0065): Identify keeps its ticks in the URL, so a link, a reload or Back
    // shows the same selection. Back matters most: when the browser has not kept the page
    // in memory it loads it again, and before this the ticks were gone. Headless Chrome
    // never keeps it (its back-forward cache is off), so Back here is always that case.
    name: 'identify: the ticks live in the URL, so Back brings back them, the open sections and both scroll positions',
    async run({ page, origin }) {
      await page.goto(`${origin}/identify/`, { waitUntil: 'domcontentloaded' });
      const category = page.locator('pnwm-identify .pnwm-kfp-category').first();
      await clickDisclosure(category.locator('h2 button').first(), 'a character category heading');
      await clickDisclosure(category.locator('fieldset legend button').first(), 'a question heading');
      await category.locator('fieldset input[type="checkbox"]').first().check();
      // Parenthesized: it is compared with === below, which binds tighter than ??.
      const countText = `(document.querySelector('key-results-grid .pnwm-krg-count')?.textContent ?? '')`;
      // A count above 0: before the key matrix arrives a tick shows "0 species match".
      await page.waitForFunction(`/^[1-9][\\d,]* species match/.test(${countText})`);
      const count = (await page.evaluate(countText)) as string;

      const search = new URL(page.url()).search;
      if (!/^\?[a-z0-9-]+=[a-z0-9-]+$/.test(search)) {
        fail(`ticking one character should put one question=state in the URL; it reads ${JSON.stringify(search)}.`);
      }

      // Open a second category with no tick in it: the URL does not say it is open, so
      // only the saved history entry can bring it back.
      const second = page.locator('pnwm-identify .pnwm-kfp-category').nth(1).locator('h2 button').first();
      await clickDisclosure(second, 'a second category heading');
      // Open every other category too, so the panel, which scrolls on its own above
      // 768px, is taller than the window; then scroll it, and the window.
      const closed = page.locator('pnwm-identify .pnwm-kfp-category h2 button[aria-expanded="false"]');
      for (let left = await closed.count(); left > 0; left = await closed.count()) {
        await closed.first().click();
        await page.waitForFunction(`document.querySelectorAll('pnwm-identify .pnwm-kfp-category h2 button[aria-expanded="false"]').length < ${left}`);
      }
      const panel = `document.querySelector('.pnwm-identify-panel')`;
      await page.evaluate(`${panel}.scrollTop = 300`);
      const panelScrolled = (await page.evaluate(`${panel}.scrollTop`)) as number;
      if (panelScrolled < 200) fail(`the filter panel did not scroll (${panelScrolled}px), so this check cannot test restoring it.`);
      await page.evaluate('window.scrollTo(0, 1200)');
      const scrolled = (await page.evaluate('window.scrollY')) as number;
      if (scrolled < 200) fail(`the page did not scroll (${scrolled}px), so this check cannot test restoring it.`);
      // Clicked from inside the page: Playwright's own click would first scroll the card
      // into view, and the page would leave from somewhere else.
      await page.evaluate(`(() => {
        const cards = document.querySelectorAll('key-results-grid a.pnwm-krg-card');
        cards[Math.min(12, cards.length - 1)].click();
      })()`);
      await page.waitForURL((url) => url.pathname.startsWith('/species/'));
      await page.goBack();
      try {
        await page.waitForFunction(`${countText} === ${JSON.stringify(count)}`);
      } catch {
        fail(`after Back the results read ${JSON.stringify(await page.evaluate(countText))}, not ${JSON.stringify(count)}: the ticks were not read back from the URL.`);
      }
      if (!(await category.locator('fieldset input[type="checkbox"]').first().isChecked())) {
        fail(`after Back the count is right but the box is not ticked.`);
      }
      if ((await second.getAttribute('aria-expanded')) !== 'true') {
        fail(`after Back the second category, open when the reader left but holding no tick, is closed.`);
      }
      try {
        await page.waitForFunction(`Math.abs(window.scrollY - ${scrolled}) < 4`, undefined, { timeout: 5000 });
      } catch {
        fail(`after Back the page is at ${await page.evaluate('window.scrollY')}px, not where it was (${scrolled}px).`);
      }
      try {
        await page.waitForFunction(`Math.abs(${panel}.scrollTop - ${panelScrolled}) < 4`, undefined, { timeout: 5000 });
      } catch {
        fail(`after Back the filter panel is at ${await page.evaluate(`${panel}.scrollTop`)}px, not where it was (${panelScrolled}px).`);
      }

      // Clear all takes the ticks out of the URL. Waited for: the change, and the URL with
      // it, runs inside a view transition (ADR 0066), a frame after the click.
      await page.locator('.pnwm-kfp-sticky button').click();
      try {
        await page.waitForFunction(`location.search === ''`, undefined, { timeout: 5000 });
      } catch {
        fail(`Clear all left ${JSON.stringify(new URL(page.url()).search)} in the URL.`);
      }

      // A shared link, opened fresh: it ticks what the key has, and names what it does not.
      await page.goto(`${origin}/identify/${search}&wing-shape=round`, { waitUntil: 'domcontentloaded' });
      try {
        await page.waitForFunction(`${countText} === ${JSON.stringify(count)}`);
      } catch {
        fail(`a link to ${search} read ${JSON.stringify(await page.evaluate(countText))}, not ${JSON.stringify(count)}.`);
      }
      const notice = (await page.locator('.pnwm-identify-panel > p.pnwm-kfp-note').textContent().catch(() => null)) ?? '';
      if (!notice.includes('wing-shape')) {
        fail(`a link naming a question the key does not have ("wing-shape") showed no notice naming it.`);
      }
    },
  },
  {
    // ADR 0066: a change on /identify/ or /browse/ runs as a view transition, which names
    // the cards or rows in view for its length and then takes the names away. A name left
    // behind would make the next transition skip (two elements may not share a name), and a
    // transition that never runs fails silently, because the page still changes without it.
    // The other checks here run with transitions on, so they already prove the results
    // still change; this one proves the transitions themselves run, tidy up, and stay off
    // under reduced motion.
    name: 'motion: identify and browse changes run as view transitions and leave no names behind',
    async run({ page, origin }) {
      // Count the transitions the page starts, and those that went on to animate, before
      // any of its scripts run. A transition the browser skips (two elements sharing a
      // name, say) still starts and still runs its change; only its `ready` rejects.
      // Strings, not functions: this file has no DOM types (see HasAttributes above).
      await page.addInitScript(
        `(() => {
          const start = Document.prototype.startViewTransition;
          if (!start) return;
          window.__vtStarted = 0;
          window.__vtAnimated = 0;
          Document.prototype.startViewTransition = function (...args) {
            window.__vtStarted += 1;
            const transition = start.apply(this, args);
            transition.ready.then(() => { window.__vtAnimated += 1; }, () => {});
            return transition;
          };
        })()`,
      );
      const started = async (): Promise<number | undefined> =>
        (await page.evaluate('window.__vtStarted')) as number | undefined;
      const animated = async (): Promise<number> => (await page.evaluate('window.__vtAnimated')) as number;
      const settled = async (where: string): Promise<void> => {
        try {
          await page.waitForFunction(
            `!document.activeViewTransition && !document.querySelector('[style*="view-transition"]')`,
          );
        } catch {
          fail(`after a change on ${where}, view transition names were left on the page.`);
        }
      };

      // /identify/: tick one character.
      const tick = async (): Promise<void> => {
        await page.goto(`${origin}/identify/`, { waitUntil: 'domcontentloaded' });
        await page.locator('key-results-grid .pnwm-krg-count').waitFor({ state: 'visible' });
        const category = page.locator('pnwm-identify .pnwm-kfp-category').first();
        await clickDisclosure(category.locator('h2 button').first(), 'a character category heading');
        await clickDisclosure(category.locator('fieldset legend button').first(), 'a question heading');
        await category.locator('fieldset input[type="checkbox"]').first().check();
        // The count changes in the same update that names the new cards, so names
        // exist by the time it reads "species match", and `settled` waits them out.
        await page.waitForFunction(`/species match/.test(document.querySelector('.pnwm-krg-count')?.textContent ?? '')`);
      };
      await tick();
      if ((await started()) === undefined) {
        fail(`this browser has no document.startViewTransition, so nothing here can be checked.`);
      }
      if ((await started()) !== 1) {
        fail(`ticking a character on /identify/ started ${await started()} view transitions, not 1.`);
      }
      await settled('/identify/');
      if ((await animated()) !== 1) {
        fail(`ticking a character on /identify/ started a view transition, but the browser skipped it.`);
      }

      // /browse/: open a family.
      await page.goto(`${origin}/browse/`, { waitUntil: 'domcontentloaded' });
      await clickDisclosure(page.locator('pnwm-taxon-browser .pnwm-tb-family-row h2 button').first(), 'a family heading');
      if ((await started()) !== 1) {
        fail(`opening a family on /browse/ started ${await started()} view transitions, not 1.`);
      }
      await settled('/browse/');
      if ((await animated()) !== 1) {
        fail(`opening a family on /browse/ started a view transition, but the browser skipped it.`);
      }

      // Under reduced motion, the same change runs no transition at all.
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await tick();
      if ((await started()) !== 0) {
        fail(`under prefers-reduced-motion: reduce, ticking a character started a view transition.`);
      }
      if (await page.evaluate(`!!document.querySelector('[style*="view-transition"]')`)) {
        fail(`under prefers-reduced-motion: reduce, ticking a character left view transition names on the page.`);
      }
    },
  },
  {
    // WCAG 2.4.1: the skip link moves keyboard focus into <main>, so the next Tab goes to
    // the page's content rather than back to the top of the nav. <main> may be focusable
    // only for that moment: left focusable, it makes iOS Safari jump to its top when Back
    // restores the page (#480), which no browser here can show.
    name: 'skip link: moves focus into the page, and leaves <main> unfocusable',
    async run({ page, origin }) {
      await page.goto(`${origin}/identify/`, { waitUntil: 'domcontentloaded' });
      if (await page.evaluate(`document.querySelector('main').hasAttribute('tabindex')`)) {
        fail(`<main> has a tabindex as the page loads; iOS Safari then loses the reader's place on Back (#480).`);
      }
      await page.keyboard.press('Tab');
      if (!(await page.evaluate(`document.activeElement?.classList.contains('skip-link')`))) {
        fail(`the first Tab did not reach the skip link.`);
      }
      await page.keyboard.press('Enter');
      if (!(await page.evaluate(`document.activeElement === document.querySelector('main')`))) {
        fail(`after the skip link, focus is on ${await page.evaluate(`document.activeElement?.tagName`)}, not <main>.`);
      }
      await page.keyboard.press('Tab');
      if (!(await page.evaluate(`document.querySelector('main').contains(document.activeElement) && document.activeElement !== document.querySelector('main')`))) {
        fail(`the Tab after the skip link went to ${await page.evaluate(`document.activeElement?.outerHTML.slice(0, 80)`)}, not into the page's content.`);
      }
      if (await page.evaluate(`document.querySelector('main').hasAttribute('tabindex')`)) {
        fail(`<main> kept its tabindex after focus moved on.`);
      }
    },
  },
  {
    // #480: iOS Safari shows a page that Back restores from its back-forward cache at the
    // top, and back-scroll.ts puts it back where the reader left it. No browser here keeps
    // pages in that cache, so this sends the two events Safari sends, with the position
    // lost in between as Safari loses it, and requires the page to scroll back.
    name: 'back: a page restored from the back-forward cache returns to where it was',
    async run({ page, origin }) {
      await page.goto(`${origin}/checklist/`, { waitUntil: 'load' });
      // The filter appears above the list once its two JSON files arrive, which `load` does
      // not wait for. Appearing after the scroll, it would move the page from the position
      // read below, and the check would fail though the page was restored correctly.
      await page.locator('#checklist-state').waitFor({ state: 'visible' });
      await page.evaluate('window.scrollTo(0, 1500)');
      const left = (await page.evaluate('window.scrollY')) as number;
      if (left < 200) fail(`the checklist did not scroll (${left}px), so this check cannot test restoring it.`);
      await page.evaluate(`(() => {
        dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
        window.scrollTo(0, 0);
        dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      })()`);
      try {
        await page.waitForFunction(`Math.abs(window.scrollY - ${left}) < 4`, undefined, { timeout: 2000 });
      } catch {
        fail(`after a restore that lost the position, the page is at ${await page.evaluate('window.scrollY')}px, not where it was left (${left}px).`);
      }
      // A page loaded afresh (persisted false) is left alone. First let the restore's own
      // second looks, at 100 and 500ms, go by.
      await page.waitForTimeout(600);
      await page.evaluate(`(() => { window.scrollTo(0, 0); dispatchEvent(new PageTransitionEvent('pageshow', { persisted: false })); })()`);
      await page.waitForTimeout(600);
      if ((await page.evaluate('window.scrollY')) !== 0) {
        fail(`a page shown without the back-forward cache was scrolled to ${await page.evaluate('window.scrollY')}px.`);
      }
    },
  },
  {
    // The viewer covers a phone's screen, where Back is how a reader closes such a thing
    // (#495). So opening it adds a history entry, and the viewer is open exactly when the
    // current entry says so. Also the first half of #318: the viewer opens at all, its
    // close button takes focus and the slideshow behind it goes inert. Images are blocked
    // here, so nothing below depends on a photograph or a tile arriving.
    name: 'photo viewer: opens, and Back closes it without leaving the species page',
    async run({ page, origin, slug }) {
      const previous = `${origin}/browse/`;
      const species = `${origin}/species/${slug}/`;
      await page.goto(previous, { waitUntil: 'load' });
      await page.goto(species, { waitUntil: 'load' });

      const slideshow = page.locator('pnwm-image-slideshow');
      const viewer = slideshow.locator('.lightbox');
      const trigger = slideshow.locator('.slide-trigger');
      const shown = slideshow.locator('.slide-trigger img');
      const expectViewer = async (open: boolean, when: string): Promise<void> => {
        try {
          await viewer.waitFor({ state: open ? 'visible' : 'detached', timeout: 3000 });
        } catch {
          fail(`${when}, the photo viewer is ${open ? 'not open' : 'still open'} (the page is ${page.url()}).`);
        }
        if (page.url() !== species) fail(`${when}, the page is ${page.url()}, not ${species}.`);
      };
      const expectFocus = async (selector: string, when: string): Promise<void> => {
        try {
          await page.waitForFunction(
            `document.querySelector('pnwm-image-slideshow').shadowRoot.activeElement?.matches('${selector}')`,
            undefined,
            { timeout: 3000 },
          );
        } catch {
          fail(`${when}, focus is not on ${selector}.`);
        }
      };
      const inert = async (): Promise<boolean> =>
        (await slideshow.locator('.slideshow').getAttribute('inert')) !== null;

      try {
        await trigger.click();
      } catch {
        fail(`${slug} has no main photograph to click, so this check cannot open the viewer.`);
      }
      await expectViewer(true, 'after clicking the main photograph');
      await expectFocus('.lightbox-close', 'with the viewer open');
      if (!(await inert())) fail(`the slideshow behind the open viewer is not inert.`);

      // Stepping through photographs must not add entries: one Back still closes.
      const first = await shown.getAttribute('src');
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('ArrowRight');
      const stepped = await shown.getAttribute('src');

      // Long enough for the viewer to record the photograph, which it does once the
      // reader stops stepping (RECORD_DELAY_MS in the slideshow).
      await page.waitForTimeout(600);

      await page.goBack();
      await expectViewer(false, 'after Back');
      await expectFocus('.slide-trigger', 'after Back closed the viewer');
      if (await inert()) fail(`the slideshow is still inert after Back closed the viewer.`);

      await page.goForward();
      await expectViewer(true, 'after Forward');
      if ((await shown.getAttribute('src')) !== stepped) {
        fail(`Forward opened the viewer on a different photograph from the one it closed on (first was ${first}).`);
      }

      // A page loaded again while its entry says the viewer is open opens it again.
      await page.reload({ waitUntil: 'load' });
      await expectViewer(true, 'after reloading with the viewer open');
      if ((await shown.getAttribute('src')) !== stepped) fail(`the reloaded viewer shows a different photograph.`);

      // Leaving the page straight after a step, before the delay is over, keeps that step.
      await page.keyboard.press('ArrowRight');
      const lastStep = await shown.getAttribute('src');
      await page.goto(previous, { waitUntil: 'load' });
      await page.goBack({ waitUntil: 'load' });
      await expectViewer(true, 'after leaving straight after a step and coming back');
      if ((await shown.getAttribute('src')) !== lastStep) {
        fail(`leaving the page straight after a step lost that step.`);
      }

      await slideshow.locator('.lightbox-close').click();
      await expectViewer(false, 'after the close button');
      await expectFocus('.slide-trigger', 'after the close button');

      // Escape twice before the browser has finished going back must go back only once.
      await trigger.click();
      await expectViewer(true, 'after opening the viewer a second time');
      await page.evaluate(`(() => {
        const escape = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        escape();
        escape();
      })()`);
      await expectViewer(false, 'after Escape pressed twice');
      // Give a second, mistaken traversal time to land.
      await page.waitForTimeout(500);
      if (page.url() !== species) fail(`Escape pressed twice left the species page for ${page.url()}.`);

      // Closing left no entry behind: one Back leaves the page.
      await page.goBack();
      if (page.url() !== previous) {
        fail(`after closing the viewer, one Back went to ${page.url()}, not ${previous}.`);
      }
    },
  },
  {
    // #318 (ADR 0035, amendment of 2026-12-29): the deep-zoom viewer is built by a
    // component, from a library it loads only when asked, so a frozen or broken component
    // leaves an empty box. The requirement is that the viewer is constructed and asks for
    // the right tiles, NOT that any tile loads: the tiles are on the CDN, which the fixture
    // blocks, and a page only offers tiles the upload manifest records as uploaded. The
    // check answers each `.dzi` request itself, since a viewer whose description fails
    // gives way to a plain image (the next check).
    name: 'deep zoom: a tiled photograph opens in OpenSeadragon, and an untiled one as a plain image',
    async run({ page, origin }) {
      await page.route('**/*.dzi', fulfillDescription);
      const { requested, slug, slideshow, trigger, container, descriptor, expectCanvas, expectRequest, expectOpened } =
        await openDeepZoomSpecies(page, origin);

      let since = requested.length;
      await trigger.click();
      await expectCanvas(`opening the viewer on ${slug}`);
      await expectRequest(await descriptor(0), since, `opening the viewer on ${slug}`);
      // A step before the viewer has opened replaces it, so wait before testing that a step reuses it.
      await expectOpened(0, since, `opening the viewer on ${slug}`);
      // The viewer's own element, held so that later steps can tell whether the viewer on
      // screen is this one or another. A count of one cannot.
      const first = await container.elementHandle();
      const isFirst = async (): Promise<boolean> =>
        page.evaluate(([before, now]) => before === now, [first, await container.elementHandle()]);

      // The buttons are pictures OpenSeadragon fetches from the folder the page names
      // (/osd-images/, which the fixture serves). Without them the buttons are invisible.
      for (const title of ['Zoom in', 'Zoom out', 'Go home']) {
        const image = slideshow.locator(`#osd-viewer [title="${title}"] img`).first();
        try {
          await page.waitForFunction(
            (img: LoadedImage) => img.complete && img.naturalWidth > 0,
            await image.elementHandle(),
          );
        } catch {
          fail(`the deep-zoom viewer has no "${title}" button with a picture that loaded.`);
        }
      }

      // Stepping points the one viewer at the next photograph.
      since = requested.length;
      await slideshow.locator('.lightbox-next').click();
      await expectRequest(await descriptor(1), since, 'after "Next photo"');
      const viewers = await container.count();
      if (viewers !== 1) fail(`after "Next photo" there are ${viewers} OpenSeadragon viewers, not 1.`);
      if (!(await isFirst())) fail(`"Next photo" replaced the OpenSeadragon viewer instead of reusing it.`);

      // Closing destroys the viewer, so opening again has to construct another.
      await slideshow.locator('.lightbox-close').click();
      await slideshow.locator('.lightbox').waitFor({ state: 'detached' });
      await trigger.click();
      await expectCanvas('opening the viewer a second time');
      if (await isFirst()) {
        fail(`opening the viewer a second time brought back the old OpenSeadragon viewer, not a new one.`);
      }

      const plain = pickPlainPhotoSpeciesSlug(SITE_DIR);
      await page.goto(`${origin}/species/${plain}/`, { waitUntil: 'load' });
      since = requested.length;
      await trigger.click();
      try {
        // Attached, not visible: the photograph is on the CDN, so it never loads here.
        await slideshow.locator('.lightbox > img').waitFor({ state: 'attached' });
      } catch {
        fail(`${plain} has no deep-zoom photographs, but its viewer did not show a plain image.`);
      }
      if ((await slideshow.locator('#osd-viewer, .openseadragon-container').count()) !== 0) {
        fail(`${plain} has no deep-zoom photographs, but the viewer built a deep-zoom viewer.`);
      }
      const asked = requested.slice(since).filter((url) => url.endsWith('.dzi'));
      if (asked.length > 0) {
        fail(`${plain} has no deep-zoom photographs, but the viewer asked for ${asked.join(', ')}.`);
      }
    },
  },
  {
    // #509: when a tile set's description cannot be loaded (a CDN fault, or tiles missing
    // from the CDN), the reader gets the plain photograph and not OpenSeadragon's own
    // error message.
    name: 'deep zoom: a tiled photograph whose description does not load is shown as a plain image',
    async run({ page, origin }) {
      // Which `.dzi` requests fail, and one that is held back until the check fails it.
      const broken = new Set<string>();
      let held = '';
      let failHeld: (() => Promise<void>) | null = null;
      await page.route('**/*.dzi', (route) => {
        const url = route.request().url();
        if (url === held) {
          failHeld = () => route.abort();
          return;
        }
        return broken.has(url) ? route.abort() : fulfillDescription(route);
      });
      const { requested, slug, slideshow, trigger, figures, descriptor, expectCanvas, expectRequest, expectOpened } =
        await openDeepZoomSpecies(page, origin);
      const lightbox = slideshow.locator('.lightbox');
      const plainImage = lightbox.locator(':scope > img');
      const osd = slideshow.locator('#osd-viewer, .openseadragon-container, .openseadragon-message');
      const next = slideshow.locator('.lightbox-next');
      const previous = slideshow.locator('.lightbox-prev');
      const close = slideshow.locator('.lightbox-close');

      const failHeldDescription = async (): Promise<void> => {
        const deadline = Date.now() + TIMEOUT_MS;
        while (!failHeld) {
          if (Date.now() > deadline) fail('the slow description request was never made.');
          await page.waitForTimeout(50);
        }
        await (failHeld as () => Promise<void>)();
      };

      const expectPlain = async (nth: number, when: string): Promise<void> => {
        try {
          await plainImage.waitFor({ state: 'attached' });
        } catch {
          fail(`${when}, the viewer did not show photograph ${nth + 1} of ${slug} as a plain image.\n      ` +
            `It reads: ${JSON.stringify((await lightbox.innerText()).trim())}`);
        }
        const shown = await plainImage.getAttribute('src');
        const wanted = await figures.nth(nth).getAttribute('src');
        if (shown !== wanted) fail(`${when}, the viewer shows ${shown}, not ${wanted}.`);
        const left = await osd.count();
        if (left !== 0) fail(`${when}, the viewer still holds ${left} OpenSeadragon element(s).`);
      };
      const expectDeepZoom = async (nth: number, since: number, when: string): Promise<void> => {
        await expectCanvas(when);
        await expectOpened(nth, since, when);
        if ((await plainImage.count()) !== 0) fail(`${when}, the viewer also shows a plain image.`);
      };

      broken.add(await descriptor(0));
      let since = requested.length;
      await trigger.click();
      await expectRequest(await descriptor(0), since, `opening the viewer on ${slug}`);
      await expectPlain(0, 'when the first description failed');

      since = requested.length;
      await next.click();
      await expectDeepZoom(1, since, 'after "Next photo" from the failed photograph');

      // A step that destroys the viewer must not drop focus held inside it onto <body>.
      const canvas = slideshow.locator('#osd-viewer .openseadragon-canvas');
      const expectFocusInLightbox = async (when: string): Promise<void> => {
        const inside = await page.evaluate(`(() => {
          const root = document.querySelector('pnwm-image-slideshow').shadowRoot;
          return root.querySelector('.lightbox').contains(root.activeElement);
        })()`);
        if (!inside) fail(`${when}, focus left the viewer for the page behind it.`);
      };
      await canvas.focus();
      await page.keyboard.press('ArrowLeft');
      await expectPlain(0, 'after the left arrow key from the deep-zoom canvas');
      await expectFocusInLightbox('after stepping from the focused canvas to a plain photograph');
      since = requested.length;
      await next.click();
      await expectDeepZoom(1, since, 'after "Next photo" from the failed photograph, a second time');

      // Within one opening the failed photograph stays plain and is not asked for again.
      since = requested.length;
      await previous.click();
      await expectPlain(0, 'after "Previous photo" back to the failed photograph');
      if (requested.slice(since).includes(await descriptor(0))) {
        fail('stepping back to the failed photograph asked for its description again.');
      }
      await close.click();
      await lightbox.waitFor({ state: 'detached' });

      // Opening the viewer again tries again.
      broken.clear();
      since = requested.length;
      await trigger.click();
      await expectRequest(await descriptor(0), since, 'opening the viewer again');
      await expectDeepZoom(0, since, 'opening the viewer again after a failure');
      await page.keyboard.press('Escape');
      await lightbox.waitFor({ state: 'detached' });

      // A description that fails after the reader has stepped on changes nothing.
      held = await descriptor(0);
      since = requested.length;
      await trigger.click();
      await expectRequest(held, since, 'opening the viewer with a slow description');
      await canvas.focus();
      since = requested.length;
      await page.keyboard.press('ArrowRight');
      await expectDeepZoom(1, since, 'after the right arrow key from a photograph still loading');
      await expectFocusInLightbox('after stepping from the focused canvas of a viewer still loading');
      await failHeldDescription();
      // Give the failure time to reach the page.
      await page.waitForTimeout(500);
      const messages = await slideshow.locator('.openseadragon-message').count();
      if (messages !== 0 || (await plainImage.count()) !== 0) {
        fail('the first photograph failing after "Next photo" changed what the viewer shows for the second.');
      }
      await expectCanvas('after the earlier photograph failed');

      // The failure itself destroys the viewer too.
      await close.click();
      await lightbox.waitFor({ state: 'detached' });
      await page.reload({ waitUntil: 'load' });
      failHeld = null;
      since = requested.length;
      await trigger.click();
      await expectRequest(held, since, 'opening the viewer on the slow description again');
      await canvas.focus();
      await failHeldDescription();
      await expectPlain(0, 'when the description failed with the canvas focused');
      await expectFocusInLightbox('when the description failed with the canvas focused');
    },
  },
  {
    // #492: the slideshow brought its current thumbnail into view with scrollIntoView, which
    // scrolls the page too, so a species page opened part-way down on a phone. The page must
    // stay at the top when it loads, and must not move when the photo changes later while the
    // strip is off screen. The strip itself must still follow the current photo.
    name: 'species factsheet: the thumbnail strip scrolls by itself, never the page',
    async run({ page, origin }) {
      const slug = pickSlideshowSpeciesSlug(SITE_DIR);
      await page.setViewportSize({ width: 360, height: 650 });
      await page.goto(`${origin}/species/${slug}/`, { waitUntil: 'load' });
      const thumbs = page.locator('pnwm-image-slideshow .thumbnail');
      try {
        await thumbs.nth(1).waitFor({ state: 'attached' });
      } catch {
        fail(`/species/${slug}/ shows fewer than two thumbnails, so this check cannot test scrolling them.`);
      }
      // A smooth scroll takes several frames, so wait until the position has held still.
      const settled = async (): Promise<number> => {
        let last = -1;
        for (;;) {
          await page.waitForTimeout(500);
          const now = (await page.evaluate('window.scrollY')) as number;
          if (now === last) return now;
          last = now;
        }
      };
      const onLoad = await settled();
      if (onLoad !== 0) fail(`the page scrolled itself to ${onLoad}px on load.`);

      // Photographs are blocked here, so give the thumbnails a width of their own, enough that
      // the strip overflows and the last one is out of its view. Then choose it from a script,
      // because Playwright's own click would first scroll the page to it.
      const stripTop = await thumbs.first().evaluate((thumb: Thumbnail) => {
        for (const button of thumb.parentElement.children) button.style.width = '200px';
        return thumb.parentElement.getBoundingClientRect().top;
      });
      if (!(stripTop >= 650)) fail(`the thumbnail strip is on screen (top at ${stripTop}px), so this check cannot test leaving the page alone.`);
      const insideStrip = (): Promise<boolean> =>
        thumbs.last().evaluate((thumb: Thumbnail) => {
          const strip = thumb.parentElement.getBoundingClientRect();
          const box = thumb.getBoundingClientRect();
          return box.left >= strip.left - 1 && box.right <= strip.right + 1;
        });
      if (await insideStrip()) fail(`the last thumbnail is already in the strip's view, so this check cannot test scrolling to it.`);
      await thumbs.last().evaluate((thumb: Thumbnail) => thumb.click());
      const after = await settled();
      if (after !== 0) fail(`choosing another photo scrolled the page to ${after}px.`);
      const inStrip = await insideStrip();
      if (!inStrip) fail(`the strip did not scroll to the chosen thumbnail.`);
    },
  },
  {
    // WCAG 1.4.10 (Reflow): at 320 CSS pixels, the width of a phone and of a desktop browser at
    // 400% zoom, a page must not scroll sideways. Every page did, by 8px, because of a Pico margin
    // on the header nav, and Browse reached 474px once a state was chosen (#206). Neither shows
    // at desktop width, so nothing else here would notice it coming back.
    name: 'reflow: no page scrolls sideways at 320px',
    async run({ page, origin, slug }) {
      await page.setViewportSize({ width: 320, height: 800 });
      // A string, not a function: this file has no DOM types (see HasAttributes above).
      const widths = async (): Promise<[number, number]> =>
        (await page.evaluate(
          '[document.documentElement.scrollWidth, document.documentElement.clientWidth]',
        )) as [number, number];
      const overflowing: string[] = [];
      for (const path of ['/', '/browse/', '/identify/', `/species/${slug}/`]) {
        await page.goto(`${origin}${path}`, { waitUntil: 'load' });
        const [scroll, client] = await widths();
        if (scroll > client) overflowing.push(`${path} is ${scroll}px wide`);
      }
      // The district filter's options are the widest content Browse renders, and only appear
      // once a state is chosen. British Columbia has the longest names.
      await page.goto(`${origin}/browse/`, { waitUntil: 'load' });
      const state = page.locator('#pnwm-tb-state-filter');
      await page.waitForFunction((el: HasAttributes) => el.getAttribute('disabled') === null, await state.elementHandle());
      await state.selectOption('BC');
      const [scroll, client] = await widths();
      if (scroll > client) overflowing.push(`/browse/ with British Columbia selected is ${scroll}px wide`);
      if (overflowing.length > 0) {
        fail(`at a 320px viewport these pages scroll sideways:\n      ${overflowing.join('\n      ')}`);
      }
    },
  },
  {
    // #491: a tap opened the definition through the `mouseenter` Chrome sends after a
    // touch, and the browser's own dismissal of a popover="auto" closed it in the same tap.
    name: 'glossary: a tap opens a definition on screen, and it stays until the next tap',
    context: { viewport: { width: 360, height: 705 }, hasTouch: true, isMobile: true },
    async run({ page, origin }) {
      await page.goto(`${origin}/species/${pickGlossarySlug(SITE_DIR)}/`, { waitUntil: 'load' });
      const terms = page.locator('abbr.glossary-term');
      const open = page.locator('.glossary-popover:popover-open');
      const elsewhere = page.locator('h1').first();
      // Waits half a second first: the bug was a definition that opened and then closed.
      const expectOpen = async (count: number, after: string): Promise<void> => {
        await page.waitForTimeout(500);
        const found = await openTerms(page);
        if (found.length !== count) {
          fail(`after ${after}, ${found.length} definition(s) are open (${found.join(', ') || 'none'}), not ${count}.`);
        }
      };

      const first = terms.first();
      const last = terms.last();
      await first.tap();
      await expectOpen(1, 'a tap on a term');
      // Lay a link under the middle of the definition: a tap there must close the
      // definition and go no further. The popover is in the top layer, above the link.
      const box = (await open.boundingBox())!;
      const x = box.x + box.width / 2;
      const y = box.y + Math.min(box.height, 705 - box.y) / 2;
      await page.evaluate(
        `document.body.insertAdjacentHTML('beforeend', '<a id="under-definition" href="#followed" ' +
          'style="position:fixed;left:${x - 30}px;top:${y - 30}px;width:60px;height:60px;z-index:99999">under</a>')`,
      );
      await page.touchscreen.tap(x, y);
      await expectOpen(0, 'a tap on the definition');
      if (new URL(page.url()).hash !== '') fail(`a tap on the open definition followed the link underneath it.`);
      await page.evaluate(`document.getElementById('under-definition').remove()`);
      await first.tap();
      await expectOpen(1, 'a tap on the term after closing from the definition');
      await elsewhere.tap();
      await expectOpen(0, 'a tap elsewhere');
      await first.tap();
      await expectOpen(1, 'a second visit to the term');
      await first.tap();
      await expectOpen(0, 'a tap on the term whose definition was open');
      await first.tap();
      await expectOpen(1, 'a tap on the term just closed');
      await page.keyboard.press('Escape');
      await expectOpen(0, 'Escape');
      // The later term first: its definition opens below it, so it cannot cover the other.
      await last.tap();
      await first.tap();
      await expectOpen(1, 'taps on two terms in turn');
      const describes = await first.getAttribute('aria-describedby');
      if ((await open.getAttribute('id')) !== describes) fail(`the definition left open is not the last tapped term's.`);

      const offScreen: string[] = [];
      for (const term of await terms.all()) {
        await elsewhere.tap();
        await term.tap();
        const box = await open.boundingBox();
        if (!box || box.x < 0 || box.x + box.width > 360) {
          offScreen.push(`${await term.textContent()}: ${box ? `${box.x} to ${box.x + box.width}` : 'not open'}`);
        }
      }
      if (offScreen.length > 0) fail(`these definitions are not fully on a 360px screen:\n      ${offScreen.join('\n      ')}`);
    },
  },
  {
    // The mouse and keyboard behaviour the tap handling must leave alone.
    name: 'glossary: a mouse click keeps the hovered definition, and leaving or tabbing on closes it',
    async run({ page, origin }) {
      await page.goto(`${origin}/species/${pickGlossarySlug(SITE_DIR)}/`, { waitUntil: 'load' });
      const term = page.locator('abbr.glossary-term').first();
      const expectOpen = async (count: number, after: string): Promise<void> => {
        await page.waitForTimeout(300);
        const found = await openTerms(page);
        if (found.length !== count) {
          fail(`after ${after}, ${found.length} definition(s) are open (${found.join(', ') || 'none'}), not ${count}.`);
        }
      };

      await term.hover();
      await expectOpen(1, 'hovering a term');
      // Leaving a focused term sends both `mouseleave` and `blur`. Coming straight back
      // must cancel the hiding that each of them scheduled. Sent from inside the page, so
      // that the return is certain to fall before either timer runs out.
      await term.focus();
      await page.evaluate(`(() => {
        const term = document.querySelector('abbr.glossary-term');
        term.dispatchEvent(new MouseEvent('mouseleave'));
        term.dispatchEvent(new FocusEvent('blur'));
        term.dispatchEvent(new MouseEvent('mouseenter'));
      })()`);
      await expectOpen(1, 'leaving a term and coming straight back');
      await term.click();
      await expectOpen(1, 'a mouse click on the hovered term');
      const takesPointer = async (): Promise<string> =>
        (await page.evaluate(`getComputedStyle(document.querySelector('.glossary-popover:popover-open')).pointerEvents`)) as string;
      if ((await takesPointer()) !== 'none') fail(`a hovered definition takes pointer events, and would cover what is under it.`);
      await page.mouse.move(0, 0);
      await expectOpen(0, 'the pointer leaving');
      // The click left the term focused, and focusing it again would do nothing.
      await page.evaluate(`document.activeElement.blur()`);
      await term.focus();
      await expectOpen(1, 'focusing a term');
      if ((await takesPointer()) !== 'none') fail(`a definition opened by keyboard focus takes pointer events.`);
      await page.keyboard.press('Tab');
      // Only this term's definition: Tab can land on another term, which opens its own.
      await page.waitForTimeout(300);
      const own = await term.getAttribute('aria-describedby');
      if (await page.evaluate(`document.activeElement.getAttribute('aria-describedby') === '${own}'`)) {
        fail(`Tab did not move focus off the glossary term.`);
      }
      if (await page.evaluate(`document.getElementById('${own}').matches(':popover-open')`)) {
        fail(`after tabbing on, the term's definition is still open.`);
      }
    },
  },

  // The site search on a phone (#493, #494). A headless browser has no on-screen keyboard,
  // so a short window stands in for the area the keyboard leaves visible.
  {
    // #493: the results open below the search box, so the box has to move to the top of the
    // visible area and the list has to end inside it, or the keyboard covers the results.
    name: 'search on a phone: the box moves to the top and the results fit in the window',
    async run({ page, origin }) {
      await page.setViewportSize({ width: 360, height: 650 });
      await page.goto(`${origin}/`, { waitUntil: 'load' });
      await page.locator('#site-search[data-ready="true"]').waitFor({ state: 'attached' });
      await page.locator('.site-search-input').fill('luna');
      await page.locator('#site-search-listbox [role="option"]').first().waitFor({ state: 'visible' });

      const inputTop = `document.querySelector('.site-search-input').getBoundingClientRect().top`;
      const listBottom = `document.querySelector('#site-search-results').getBoundingClientRect().bottom`;
      const top = (await page.evaluate(inputTop)) as number;
      if (top < 0 || top > 16) {
        fail(`with results showing, the search box is ${top}px from the top of the window, not at the top.`);
      }
      // The second height is about what a Galaxy S22 leaves above its keyboard.
      for (const height of [650, 355]) {
        await page.setViewportSize({ width: 360, height });
        try {
          await page.waitForFunction(`${listBottom} <= ${height}`, undefined, { timeout: 5000 });
        } catch {
          fail(`in a window ${height}px tall the results end at ${await page.evaluate(listBottom)}px.`);
        }
      }
    },
  },
  {
    // #494: a phone keyboard has no arrow keys, so nothing is ever highlighted, and its
    // search key sends Enter. That closes the keyboard, by taking focus off the input,
    // and leaves the results showing.
    name: 'search on a phone: Enter with no result highlighted leaves the results showing',
    async run({ page, origin }) {
      await page.setViewportSize({ width: 360, height: 650 });
      await page.goto(`${origin}/`, { waitUntil: 'load' });
      await page.locator('#site-search[data-ready="true"]').waitFor({ state: 'attached' });
      const input = page.locator('.site-search-input');
      const results = page.locator('#site-search-results');
      const inInput = `document.activeElement === document.querySelector('.site-search-input')`;
      const focusedOption = `document.activeElement?.id ?? ''`;

      // Pressed at once, before the results for the query have arrived.
      await input.fill('luna');
      await input.press('Enter');
      try {
        await page.waitForFunction(`!(${inInput})`, undefined, { timeout: 5000 });
      } catch {
        fail('Enter with no result highlighted left focus in the input, so a phone keeps its keyboard open.');
      }
      if (!(await results.isVisible())) fail('Enter with no result highlighted did not leave the results showing.');
      if (new URL(page.url()).pathname !== '/') fail(`Enter with no result highlighted opened ${page.url()}.`);

      for (const id of ['site-search-option-0', 'site-search-option-1']) {
        await page.keyboard.press('Tab');
        const focused = await page.evaluate(focusedOption);
        if (focused !== id) fail(`Tab after Enter should reach ${id}; focus is on ${JSON.stringify(focused)}.`);
      }

      await page.keyboard.press('Escape');
      if (await results.isVisible()) fail('Escape on a result did not close the list.');
      if (!(await page.evaluate(inInput))) fail('Escape on a result did not return focus to the input.');

      // Enter that confirms an input method's candidate is not the end of typing.
      await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
      if (!(await page.evaluate(inInput))) fail('Enter during input-method composition took focus off the input.');

      await input.press('Enter');
      await results.waitFor({ state: 'visible' });
      await page.mouse.click(5, 640);
      try {
        await results.waitFor({ state: 'hidden', timeout: 5000 });
      } catch {
        fail('a click outside the search did not close the list that Enter left showing.');
      }
    },
  },
];

// ---------------------------------------------------------------------------
// Touch on the occurrence map and the plate viewer (ADR 0068, #489, #490)
// ---------------------------------------------------------------------------

// A phone: a narrow viewport and a touch screen. The gestures below are sent over the
// Chrome DevTools Protocol, so they pass through the browser's own touch handling, and
// whether the page scrolls is decided by `touch-action` exactly as on a real phone.
const PHONE: BrowserContextOptions = { viewport: { width: 360, height: 700 }, hasTouch: true, isMobile: true };

/** Where a map or plate is looking. */
interface View {
  x: number;
  y: number;
  zoom: number;
}

// Neither Leaflet nor OpenSeadragon writes its centre or zoom into the DOM, so this is
// the one place the checks read a component's own fields.
const MAP_VIEW = `(() => {
  const map = document.querySelector('pnwm-occurrence-map')._map;
  const { lat, lng } = map.getCenter();
  return { x: lng, y: lat, zoom: map.getZoom() };
})()`;
const PLATE_VIEW = `(() => {
  const viewport = document.querySelector('pnwm-plate-viewer')._viewer.viewport;
  const { x, y } = viewport.getCenter(true);
  return { x, y, zoom: viewport.getZoom(true) };
})()`;

/** Read a view once it has stopped changing, so no animation is still in flight. */
async function settledView(page: Page, expression: string): Promise<View> {
  let last = '';
  for (let tries = 0; tries < 40; tries++) {
    const now = JSON.stringify(await page.evaluate(expression));
    if (now === last) return JSON.parse(now) as View;
    last = now;
    await page.waitForTimeout(250);
  }
  return fail('the view never stopped changing.');
}

function sameView(a: View, b: View): boolean {
  return Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6 && Math.abs(a.zoom - b.zoom) < 1e-6;
}

interface Scrollable {
  scrollIntoView(options: { block: 'center'; behavior: 'instant' }): void;
}

const scrollTop = async (page: Page): Promise<number> => (await page.evaluate('window.scrollY')) as number;

/** Scroll `surface` to the middle of the screen and return a point at its centre. */
async function centreOnScreen(page: Page, surface: Locator): Promise<{ x: number; y: number }> {
  await surface.evaluate((el: Scrollable) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await page.waitForTimeout(100);
  const box = await surface.boundingBox();
  if (!box) return fail('the surface to touch has no box on screen.');
  return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
}

interface Finger {
  from: { x: number; y: number };
  to: { x: number; y: number };
}

/**
 * Put fingers on the screen, move them in steps and lift them.
 *
 * `Input.synthesizeScrollGesture` would say this more briefly, but in headless Chromium 159
 * it moves nothing, even on a page of plain text.
 */
async function touch(page: Page, cdp: CDPSession, fingers: Finger[]): Promise<void> {
  const points = (done: number) => fingers.map(({ from, to }, id) => ({
    id, x: from.x + (to.x - from.x) * done, y: from.y + (to.y - from.y) * done,
  }));
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: points(0) });
  for (let step = 1; step <= 12; step++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: points(step / 12) });
    await page.waitForTimeout(16);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

const hintIn = (surface: Locator): Locator => surface.locator('.pnwm-gesture-hint');

/** The hint counts as shown when a sighted reader could read it, not merely when it exists. */
async function hintIsShown(surface: Locator): Promise<boolean> {
  const hint = hintIn(surface);
  if ((await hint.count()) === 0) return false;
  return (await hint.getAttribute('data-shown')) !== null;
}

/**
 * The behaviour the map and the plate share: one finger scrolls the page and shows the
 * hint, two fingers zoom and move the surface, and a mouse drags it and zooms it with
 * the wheel as before. The mouse is used on the same page as the touches, which is a
 * laptop with both.
 */
async function checkGestures(
  page: Page,
  surface: Locator,
  viewExpression: string,
  name: 'map' | 'plate',
): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  let at = await centreOnScreen(page, surface);
  const before = await settledView(page, viewExpression);
  const top = await scrollTop(page);

  // Upwards, as a reader swipes to go on down the page.
  await touch(page, cdp, [{ from: at, to: { x: at.x, y: at.y - 200 } }]);
  const hinted = await hintIsShown(surface);
  await page.waitForTimeout(600);
  const scrolled = (await scrollTop(page)) - top;
  if (scrolled < 150) fail(`a one-finger swipe of 200px on the ${name} scrolled the page by ${scrolled}px.`);
  if (!sameView(await settledView(page, viewExpression), before)) {
    fail(`a one-finger swipe moved the ${name}.`);
  }
  if (!hinted) fail(`a one-finger swipe on the ${name} showed no hint.`);
  const text = (await hintIn(surface).textContent()) ?? '';
  if (text !== `Use two fingers to move the ${name}`) fail(`the hint reads ${JSON.stringify(text)}.`);
  if ((await hintIn(surface).getAttribute('aria-hidden')) !== 'true') {
    fail(`the hint is not hidden from screen readers, which would announce it on every swipe.`);
  }
  try {
    await page.waitForFunction(
      (el: HasAttributes) => el.getAttribute('data-shown') === null,
      await hintIn(surface).elementHandle(),
      { timeout: 4000 },
    );
  } catch {
    fail(`the hint on the ${name} did not go away.`);
  }

  at = await centreOnScreen(page, surface);
  const dragTop = await scrollTop(page);
  await touch(page, cdp, [-40, 40].map((dx) => ({
    from: { x: at.x + dx, y: at.y },
    to: { x: at.x + dx + 60, y: at.y + 60 },
  })));
  const dragged = await settledView(page, viewExpression);
  if (sameView(dragged, before)) fail(`dragging with two fingers did not move the ${name}.`);
  if ((await scrollTop(page)) !== dragTop) fail(`dragging the ${name} with two fingers also scrolled the page.`);
  if (await hintIsShown(surface)) fail(`a two-finger drag showed the one-finger hint on the ${name}.`);

  // A pinch: two fingers moving apart.
  await touch(page, cdp, [-1, 1].map((side) => ({
    from: { x: at.x + side * 30, y: at.y },
    to: { x: at.x + side * 120, y: at.y },
  })));
  const pinched = await settledView(page, viewExpression);
  if (pinched.zoom <= dragged.zoom) fail(`a pinch did not zoom the ${name} (${dragged.zoom} -> ${pinched.zoom}).`);
  if (await hintIsShown(surface)) fail(`a pinch showed the one-finger hint on the ${name}.`);

  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x - 60, at.y - 60, { steps: 8 });
  await page.mouse.up();
  const mouseDragged = await settledView(page, viewExpression);
  if (mouseDragged.x === pinched.x && mouseDragged.y === pinched.y) {
    fail(`a mouse drag no longer moves the ${name} after it has been touched.`);
  }
  if (await hintIsShown(surface)) fail(`a mouse drag showed the touch hint on the ${name}.`);

  // Several wheel events close together, as a trackpad sends them: each must be kept
  // from scrolling the page, including the ones a viewer ignores for arriving too soon.
  const wheelTop = await scrollTop(page);
  for (let turn = 0; turn < 4; turn++) await page.mouse.wheel(0, 120);
  await page.waitForTimeout(300);
  const wheeled = await settledView(page, viewExpression);
  if (wheeled.zoom >= mouseDragged.zoom) fail(`the mouse wheel no longer zooms the ${name}.`);
  if ((await scrollTop(page)) !== wheelTop) fail(`the mouse wheel on the ${name} scrolled the page.`);
}

/**
 * A reader can flip a plate left to right with the F key. The wheel must still zoom about
 * the point under the cursor, not about its mirror image.
 */
async function checkFlippedWheelZoom(page: Page, surface: Locator): Promise<void> {
  await page.evaluate(`(() => {
    const viewer = document.querySelector('pnwm-plate-viewer')._viewer;
    viewer.viewport.zoomTo(viewer.viewport.getHomeZoom() * 3, null, true);
    viewer.viewport.applyConstraints(true);
    viewer.canvas.focus();
  })()`);
  await page.keyboard.press('f');
  if (!(await page.evaluate(`document.querySelector('pnwm-plate-viewer')._viewer.viewport.getFlip()`))) {
    fail('pressing F did not flip the plate.');
  }
  await centreOnScreen(page, surface);
  const box = (await surface.boundingBox())!;
  // A quarter of the way across, so the point and its mirror image are far apart.
  const offset = { x: Math.round(box.width / 4), y: Math.round(box.height / 2) };
  // The point of the plate shown there. A flipped viewport draws its own pixels mirrored.
  const under = `(() => {
    const { viewport } = document.querySelector('pnwm-plate-viewer')._viewer;
    const pixel = viewport.getContainerSize();
    pixel.x -= ${offset.x};
    pixel.y = ${offset.y};
    const point = viewport.pointFromPixel(pixel, true);
    return { x: point.x, y: point.y, zoom: viewport.getZoom(true) };
  })()`;
  const before = await settledView(page, under);
  await page.mouse.move(box.x + offset.x, box.y + offset.y);
  await page.mouse.wheel(0, -120);
  const after = await settledView(page, under);
  if (after.zoom <= before.zoom) fail('the wheel did not zoom the flipped plate.');
  // In viewport units, where the plate is 1 wide.
  if (Math.hypot(after.x - before.x, after.y - before.y) > 0.005) {
    fail(
      `zooming the flipped plate with the wheel moved the point under the cursor from ` +
        `${before.x.toFixed(3)}, ${before.y.toFixed(3)} to ${after.x.toFixed(3)}, ${after.y.toFixed(3)}.`,
    );
  }
}

/** In the full-page view one finger moves the plate, so the hint must not stay up there. */
async function checkFullPageHidesHint(page: Page, surface: Locator): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  const at = await centreOnScreen(page, surface);
  // Sideways, so the page does not scroll the viewer's buttons off the screen.
  await touch(page, cdp, [{ from: at, to: { x: at.x + 80, y: at.y } }]);
  // Held as a handle because the full-page view moves the viewer elsewhere in the page.
  const hint = (await hintIn(surface).elementHandle())!;
  if ((await hint.getAttribute('data-shown')) === null) fail('a sideways drag showed no hint.');
  await surface.locator('[title="Toggle full page"]').tap();
  // Read at once: left alone, the hint would go by itself after a second and a half.
  const stillShown = (await hint.getAttribute('data-shown')) !== null;
  if (!(await page.evaluate(`document.querySelector('.openseadragon-container')?.closest('pnwm-plate-viewer') === null`))) {
    fail('the full-page button did not open the full-page view.');
  }
  if (stillShown) fail('the hint stayed up in the full-page view, where one finger moves the plate.');
}

const TOUCH_CHECKS: Check[] = [
  {
    name: 'touch: one finger scrolls past the occurrence map, two move it, and a control brings the records back',
    context: PHONE,
    async run({ page: phone, origin, slug }) {
      await phone.goto(`${origin}/species/${slug}/`, { waitUntil: 'load' });
      const map = phone.locator('pnwm-occurrence-map [role="region"]');
      await map.locator('path.leaflet-interactive').first().waitFor({ state: 'attached' });
      await centreOnScreen(phone, map);
      const records = await settledView(phone, MAP_VIEW);

      await checkGestures(phone, map, MAP_VIEW, 'map');

      const control = map.getByRole('button', { name: 'Return to all records' });
      if ((await control.count()) !== 1) fail('the map has no "Return to all records" button.');
      // Leaflet rounds a fit to the pixels of the view it starts from, so "the same
      // view" is allowed to differ by one pixel at this zoom (given in degrees).
      const pixel = 360 / (256 * 2 ** records.zoom);
      const requireRecords = async (after: string): Promise<void> => {
        const view = await settledView(phone, MAP_VIEW);
        if (view.zoom !== records.zoom || Math.abs(view.x - records.x) > pixel || Math.abs(view.y - records.y) > pixel) {
          fail(`${after}, "Return to all records" left the map at ${JSON.stringify(view)}, not ${JSON.stringify(records)}.`);
        }
      };
      await control.tap();
      await requireRecords('After a tap');

      // It says it is a button, so it must answer both of a button's keys.
      for (const key of ['Enter', 'Space']) {
        await phone.evaluate(`document.querySelector('pnwm-occurrence-map')._map.panBy([80, 80], { animate: false })`);
        await control.focus();
        const top = await scrollTop(phone);
        await phone.keyboard.press(key);
        await requireRecords(`After ${key}`);
        if ((await scrollTop(phone)) !== top) fail(`${key} on "Return to all records" also scrolled the page.`);
      }

      // A tap is not a drag: it opens the marker's popup and shows no hint.
      await centreOnScreen(phone, map);
      await map.locator('path.leaflet-interactive').last().tap({ force: true });
      await phone.locator('.leaflet-popup').waitFor({ state: 'visible' });
      if (await hintIsShown(map)) fail('tapping a record marker showed the hint.');

      // Take the component out of the page and put it back, then redraw, which builds a
      // new map in the same element. Nothing left over from the first map may still act.
      await phone.evaluate(`(() => {
        const element = document.querySelector('pnwm-occurrence-map');
        const { parentNode, nextSibling } = element;
        element.remove();
        parentNode.insertBefore(element, nextSibling);
        element._renderMap();
      })()`);
      const at = await centreOnScreen(phone, map);
      const rebuilt = await settledView(phone, MAP_VIEW);
      const cdp = await phone.context().newCDPSession(phone);
      await touch(phone, cdp, [{ from: at, to: { x: at.x, y: at.y - 200 } }]);
      const hints = await hintIn(map).count();
      if (hints !== 1) fail(`the rebuilt map has ${hints} hints over it, not one.`);
      await centreOnScreen(phone, map);
      await phone.mouse.move(at.x, at.y);
      await phone.mouse.down();
      await phone.mouse.move(at.x - 60, at.y - 60, { steps: 8 });
      await phone.mouse.up();
      if (sameView(await settledView(phone, MAP_VIEW), rebuilt)) {
        fail('after the map was rebuilt and then touched, a mouse drag no longer moves it.');
      }
    },
  },
  {
    name: 'touch: one finger scrolls past the plate, two move it',
    context: PHONE,
    async run({ page: phone, origin }) {
      const slug = readdirSync(join(SITE_DIR, 'plates'), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort()[0];
      if (!slug) fail('the build has no plate pages.');
      await phone.goto(`${origin}/plates/${slug}/`, { waitUntil: 'load' });
      // The tiles are blocked like every other CDN request. The viewer is given the
      // plate's size, so it opens and can be moved and zoomed without them.
      await phone.waitForFunction(`document.querySelector('pnwm-plate-viewer')._viewer?.isOpen()`);
      // Zoom in first: a plate that only just fits its viewer has nowhere to be dragged.
      await phone.evaluate(`(() => {
        const viewport = document.querySelector('pnwm-plate-viewer')._viewer.viewport;
        viewport.zoomTo(viewport.getHomeZoom() * 3, null, true);
        viewport.applyConstraints(true);
      })()`);
      const surface = phone.locator('pnwm-plate-viewer #viewer');
      await checkGestures(phone, surface, PLATE_VIEW, 'plate');
      await checkFlippedWheelZoom(phone, surface);
      await checkFullPageHidesHint(phone, surface);
    },
  },
];

CHECKS.push(...TOUCH_CHECKS);

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------

/** What one check produced: its failure text, if any, and anything the page threw. */
export interface CheckOutcome {
  name: string;
  /** Null when every assertion passed. */
  failure: string | null;
  /** First lines of any uncaught page exceptions, in order. */
  pageErrors: string[];
}

/**
 * Decide the process exit code from what the checks produced, and say so.
 *
 * Split out from the run loop so the rule can be tested without a browser. It
 * is a small rule, and it is the one place where getting it backwards would
 * make every other line in this file pointless: a gate that reports failures
 * and then exits 0 is worse than no gate, because CI goes green over it.
 *
 * A check that passed its assertions but left an uncaught exception on the page
 * counts as failed. Under #315 nothing threw at all, so silence is not
 * reassurance — but noise is definitely not health.
 */
export function summarize(outcomes: CheckOutcome[], log = console.log, logError = console.error): number {
  let failed = 0;
  for (const outcome of outcomes) {
    if (outcome.failure === null && outcome.pageErrors.length === 0) {
      log(`[browser-smoke] ok   ${outcome.name}`);
      continue;
    }
    failed++;
    logError(`[browser-smoke] FAIL ${outcome.name}`);
    if (outcome.failure !== null) {
      logError(`      ${outcome.failure}`);
    } else {
      logError(`      passed its assertions but the page threw ${outcome.pageErrors.length} uncaught error(s):`);
    }
    for (const pageError of outcome.pageErrors.slice(0, 3)) {
      logError(`      page threw: ${pageError}`);
    }
  }
  // An empty outcome list is a failure, not a pass: it means the run checked
  // nothing, which is exactly the shape of "green while checking nothing".
  if (outcomes.length === 0) {
    logError('[browser-smoke] no checks ran.');
    return 1;
  }
  if (failed > 0) {
    logError(`[browser-smoke] ${failed} of ${outcomes.length} check(s) failed.`);
    return 1;
  }
  log(`[browser-smoke] all ${outcomes.length} checks passed.`);
  return 0;
}

export async function runSmokeChecks(): Promise<number> {
  if (!existsSync(SITE_DIR)) {
    console.error(`[browser-smoke] ERROR: SITE_DIR "${SITE_DIR}" does not exist. Run the build first.`);
    return 1;
  }

  const slug = process.env['SMOKE_SPECIES'] || pickSpeciesSlug(SITE_DIR);
  const { origin, close } = await serveSite(SITE_DIR);
  console.log(`[browser-smoke] serving ${SITE_DIR} at ${origin}`);
  console.log(`[browser-smoke] species under test: ${slug}`);

  let browser: Browser | null = null;
  const outcomes: CheckOutcome[] = [];
  try {
    try {
      browser = await launchBrowser();
    } catch (err) {
      // No browser is an environment problem, not a site defect. Say so in
      // words rather than a stack trace — but still exit non-zero, because a
      // gate that skips itself when it cannot run is the "green while checking
      // nothing" failure mode (ADR 0033).
      console.error(`[browser-smoke] ERROR: ${err instanceof Error ? err.message : String(err)}`);
      return 1;
    }
    for (const check of CHECKS) {
      // A fresh page per check: no cross-check state, and each one's uncaught
      // exceptions belong to it alone.
      const { page, errors } = await openPage(browser, origin, check.context);
      let failure: string | null = null;
      try {
        await check.run({ page, origin, slug });
      } catch (err) {
        // Playwright's own errors carry a retry log dozens of lines long. Keep
        // the first few — the useful part is always at the top — so one failing
        // check cannot bury the others.
        failure = err instanceof SmokeFailure
          ? err.message
          : `unexpected error: ${(err instanceof Error ? err.message : String(err)).split('\n').slice(0, 4).join('\n      ')}`;
      } finally {
        await page.close();
      }
      outcomes.push({ name: check.name, failure, pageErrors: errors.map((e) => e.message.split('\n')[0] ?? '') });
    }
  } finally {
    if (browser) await browser.close();
    await close();
  }

  return summarize(outcomes);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(await runSmokeChecks());
}
