// src/_lib/photo-display.ts
//
// WHICH PHOTOGRAPH A SURFACE SHOWS. One module, so the answer is stated once (#338).
//
// Six surfaces render photographs out of data/images.csv, and before this module each
// implemented its own selection inline: two DuckDB ORDER BYs, two JS sorts, two Nunjucks
// expressions, in four files across three languages. Every one was locally sensible and
// none of them could be asked a question. Building the hidden-images report (#299) needed
// exactly that question answered and got it wrong three times running.
//
// TWO QUESTIONS, NOT ONE. This module answers the first; photo-display-index.ts derives
// the second from it.
//
//   1. SELECTION — given a surface and a scope, which row do I render?
//      Per (surface, species-or-genus) → one row, or an ordered list. Asked at build time
//      by a caller that already knows where it is. That is everything below.
//   2. LOCATION — given a photograph, where does it appear?
//      Per photograph → a set of surfaces. It is the transitive closure of (1): run every
//      picker across the catalogue and invert. A derived artifact, not a peer function —
//      see photo-display-index.ts.
//
// A SPECIES DOES NOT SHOW A PHOTOGRAPH; A SURFACE DOES. The genus strip is not keyed by
// species at all — it takes four images across a whole genus — so no per-species function
// can predict it, which is why `pickGenusStrip` takes the genus's slugs and not a slug.
//
// THE ORDERING IS ALSO A SQL FRAGMENT. src/_data/taxon.ts and scripts/build-key.ts select
// over the whole images table in DuckDB, so a per-species TypeScript function is the wrong
// signature for them. `WEIGHT_ORDER_SQL` and `NON_VENTRAL_SQL` are what they order and
// filter by; `compareByWeight` and `isVentral` are the same rules for callers holding rows
// in memory. Keeping the pair adjacent is what makes them stay in agreement — and
// scripts/check-display-index.ts checks the whole model against the emitted HTML on every
// build, because a model of a consumer that nothing verifies is how this got wrong before.
//
// Prose version, with the per-surface consequences: docs/reference/photo-display-rules.md.

/**
 * Anything the ordering applies to: a row that may carry a weight.
 *
 * Optional, because callers hand in rows of their own shape — a DuckDB projection, an
 * Eleventy data row, a synthetic tile stand-in with no weight at all — and every picker
 * is generic over that shape rather than forcing a conversion at each call site. A row
 * with no weight sorts last, and a stable sort over rows that all lack one preserves the
 * order it was handed.
 */
export interface Weighted {
  weight?: number | null;
}

/** A row that can be filtered by view. Only Browse does. */
export interface Viewed {
  view?: string | null;
}

/** The `data/images.csv` fields a display rule reads. Everything else is caption metadata. */
export interface DisplayRow {
  species_slug: string;
  filename: string;
  /** `TRY_CAST(weight AS INTEGER)` — null when the cell is blank or unparseable. */
  weight: number | null;
  /** `dorsal` | `ventral` | `lateral` | `head`, or null when unclassified. */
  view?: string | null;
}

/**
 * The six surfaces that render a catalogued photograph, and the seven rules between
 * them — Browse picks differently at the genus level than above it.
 */
export type Surface =
  | 'account'
  | 'browse-card'
  | 'browse-genus-strip'
  | 'browse-higher-strip'
  | 'identify'
  | 'similar'
  | 'share';

/**
 * What high-resolution tiles do to a surface's selection. Stated once here because it was
 * the asymmetry nobody could see: only the account knew tiles existed, so tiling a species
 * silently removed its catalogued photographs from its own page while leaving them on
 * `/browse/`, on Identify and on other species' pages (#338, #299).
 *
 *   supplements — every tile renders, and so does every catalogued photograph whose
 *                 specimen and view no tile covers (ADR 0041). Before ADR 0041 the account
 *                 policy was `replaces` — tiles INSTEAD OF the catalogued photographs — and
 *                 33 photographs the curator asked to see appeared nowhere (#336).
 *   prefers     — a tile is used when there is one, otherwise the catalogued photograph
 *   fallback    — catalogued photographs win; a tile is used only when there are none
 *   ignores     — the surface never consults tile status at all
 */
export type TilePolicy = 'supplements' | 'prefers' | 'fallback' | 'ignores';

export const TILE_POLICY: Record<Surface, TilePolicy> = {
  'account': 'supplements',
  'browse-card': 'fallback',
  'browse-genus-strip': 'fallback',
  'browse-higher-strip': 'fallback',
  'identify': 'ignores',
  'similar': 'ignores',
  'share': 'prefers',
};

/** How many images a Browse strip holds, at every level of the tree. */
export const STRIP_SIZE = 4;

// ---------------------------------------------------------------------------
// Layer 1 — the ordering, in both dialects
// ---------------------------------------------------------------------------

/**
 * `weight` orders a species' photographs, low first, and therefore selects them: the
 * lowest-weight row is what every surface below that takes "the first" shows. It is the
 * only selector — a curator promotes a photograph by giving it the lowest weight for its
 * species. (A `navigational` flag once claimed that role; it was empty in all 4,034 rows
 * and was removed in ADR 0039.)
 */
export const WEIGHT_ORDER_SQL = 'TRY_CAST(weight AS INTEGER)';

/**
 * Browse excludes ventral (underside) shots; those belong on the account, not in the tree
 * (#107). A row with a BLANK view is kept — unclassified is not confirmed-ventral, and
 * `IS DISTINCT FROM` is what keeps NULL on the safe side of that. No other surface filters
 * by view.
 */
export const NON_VENTRAL_SQL = `view IS DISTINCT FROM 'ventral'`;

/** The in-memory twin of `WEIGHT_ORDER_SQL`. An absent weight sorts last, never first. */
export function compareByWeight(a: Weighted, b: Weighted): number {
  return (a.weight ?? Number.MAX_SAFE_INTEGER) - (b.weight ?? Number.MAX_SAFE_INTEGER);
}

/** The in-memory twin of `NON_VENTRAL_SQL`. */
export function isVentral(view: string | null | undefined): boolean {
  return view === 'ventral';
}

/** A stable copy in display order. Never sorts the caller's array in place. */
export function orderByWeight<T extends Weighted>(rows: readonly T[]): T[] {
  return rows.slice().sort(compareByWeight);
}

// ---------------------------------------------------------------------------
// Layer 1b — tile coverage: does a published tile show this specimen and view?
// ---------------------------------------------------------------------------

/** A row that names which specimen and view it photographs. Only the account compares these. */
export interface SpecimenView {
  specimen?: string | null;
  view?: string | null;
}

/** One published tile set from data/species-photos.json: a specimen letter and a `D`/`V` view. */
export interface TileSpecimenLike {
  specimen_id: string;
  view: string;
}

/**
 * images.csv spells views `dorsal`/`ventral`; species-photos.json spells them `D`/`V`.
 * Two vocabularies for one concept, so a comparison that forgets to normalise finds
 * ZERO matches — and zero matches reads as "no tile covers this photograph", which is how
 * the hidden-images report once claimed every row on every tiled species was hidden
 * (docs/lessons-learned.md). Returns '' when there is nothing to compare.
 */
export function normalizeView(raw: string | null | undefined): string {
  const v = (raw ?? '').trim().toLowerCase();
  if (v === 'dorsal' || v === 'd') return 'D';
  if (v === 'ventral' || v === 'v') return 'V';
  return '';
}

/** Coverage key for one specimen+view, or null when the row cannot be keyed. */
export function coverageKey(specimen: string | null | undefined, view: string | null | undefined): string | null {
  const s = (specimen ?? '').trim().toUpperCase();
  const v = normalizeView(view);
  return s && v ? `${s}|${v}` : null;
}

/** The keys a species' published tiles cover. */
export function tileCoverage(tiles: readonly TileSpecimenLike[]): Set<string> {
  const keys = new Set<string>();
  for (const tile of tiles) {
    const key = coverageKey(tile.specimen_id, tile.view);
    if (key) keys.add(key);
  }
  return keys;
}

/**
 * How one catalogued photograph stands against a tiled species' tiles.
 *
 *   covered     — a tile shows the same specimen and view, so the tile is the better copy.
 *                 Every catalogued row of that specimen and view is covered — there can be
 *                 more than one (#341), and a tile stands in for all of them.
 *   uncovered   — no tile shows it; the account renders the photograph itself. A row whose
 *                 view is one tiles never have (`lateral`, `head`) is uncovered by
 *                 definition, since no tile could ever match it.
 *   unmatchable — the row has a BLANK specimen or a BLANK view, so nothing can be compared.
 *                 Kept distinct from `uncovered` because showing it would risk a duplicate
 *                 of a tile and hiding it would assert something unmeasured; the account
 *                 hides it and the hidden-images report asks for the missing cell instead.
 */
export type TileOutcome = 'covered' | 'uncovered' | 'unmatchable';

export function tileOutcome(row: SpecimenView, coverage: ReadonlySet<string>): TileOutcome {
  const specimen = (row.specimen ?? '').trim();
  const view = (row.view ?? '').trim();
  if (!specimen || !view) return 'unmatchable';
  const key = coverageKey(specimen, view);
  if (key === null) return 'uncovered';
  return coverage.has(key) ? 'covered' : 'uncovered';
}

// ---------------------------------------------------------------------------
// Layer 2 — one picker per surface
// ---------------------------------------------------------------------------

/**
 * One tile, beside the catalogued photograph whose label transcription its caption carries.
 *
 * A tile set records only a specimen letter and a view; the collection data — locality,
 * date, collector — lives on the `data/images.csv` row of the same specimen and view, the
 * row the tile supersedes (#358). `row` is that row when exactly ONE matches, and null when
 * none does or when two do. Two rows under one letter and view are two different moths
 * (#341), and choosing between them by weight would print one specimen's label under a
 * photograph of the other — so neither is chosen (ADR 0046).
 */
export interface TilePairing<S, T> {
  tile: S;
  row: T | null;
}

/** One slide of a tiled account: a tile with its caption row, or a catalogued photograph. */
export type AccountSlide<S, T> =
  | ({ kind: 'tile' } & TilePairing<S, T>)
  | { kind: 'photo'; photo: T };

/**
 * What a species account displays. The one surface that knows tiles exist. With tiles,
 * every tile renders — in `tiles`, each paired with its caption row — and `photos` holds
 * the catalogued photographs no tile covers, in `weight` order: the curator's ruling on
 * #336 that a photograph the tiles do not show "should be shown on the new site"
 * (ADR 0041). Without tiles, `photos` is every row. `slides` is what the page renders,
 * in the order it renders it: with tiles, the tiles and photographs gathered by specimen
 * (ADR 0064); without, `photos` as they are. `mode` names the branch so the template and
 * the display index cannot disagree on it.
 */
export type AccountDisplay<T, S = TileSpecimenLike> =
  | { mode: 'tiles'; tiles: readonly TilePairing<S, T>[]; photos: readonly T[]; slides: readonly AccountSlide<S, T>[] }
  | { mode: 'photos'; photos: readonly T[]; slides: readonly AccountSlide<S, T>[] }
  | { mode: 'none'; photos: readonly []; slides: readonly [] };

/** The one catalogued row a tile stands in for, or null when there is none or more than one. */
function soleCoveredRow<T extends SpecimenView>(tile: TileSpecimenLike, rows: readonly T[]): T | null {
  const key = coverageKey(tile.specimen_id, tile.view);
  if (key === null) return null;
  const matches = rows.filter((row) => coverageKey(row.specimen, row.view) === key);
  return matches.length === 1 ? (matches[0] ?? null) : null;
}

/** Dorsal, then ventral, then any other view (lateral, head) or none. */
function viewRank(view: string | null | undefined): number {
  const v = normalizeView(view);
  return v === 'D' ? 0 : v === 'V' ? 1 : 2;
}

/**
 * The order of a tiled account's slides (#475, ADR 0064). Start from tiles in manifest
 * order, then the uncovered photographs by weight — ADR 0041's order, which settles which
 * specimen comes first — and then gather each specimen's slides where that specimen first
 * appears, dorsal before ventral. Without the second step a specimen tiled on one side
 * only showed that side first, whichever it was: Xestia c-nigrum led with its ventral.
 *
 * Weight does not order specimens here. On tiled species it was never set against the
 * tiles, and ordering by it would reshuffle 46 accounts, several into ventral-first.
 */
function orderSlides<S extends TileSpecimenLike, T extends SpecimenView>(
  tiles: readonly TilePairing<S, T>[],
  photos: readonly T[],
): AccountSlide<S, T>[] {
  const slides: { slide: AccountSlide<S, T>; specimen: string; view: string | null | undefined }[] = [
    ...tiles.map((pair) => ({ slide: { kind: 'tile' as const, ...pair }, specimen: pair.tile.specimen_id, view: pair.tile.view })),
    ...photos.map((photo) => ({ slide: { kind: 'photo' as const, photo }, specimen: photo.specimen ?? '', view: photo.view })),
  ];
  // A photograph with no specimen letter is its own group, so it stays where it was.
  const groupOf = slides.map((s, i) => s.specimen.trim().toUpperCase() || `#${i}`);
  const firstSeen = new Map<string, number>();
  groupOf.forEach((g, i) => { if (!firstSeen.has(g)) firstSeen.set(g, i); });
  return slides
    .map((s, i) => ({ ...s, i, group: firstSeen.get(groupOf[i]!)! }))
    .sort((a, b) => a.group - b.group || viewRank(a.view) - viewRank(b.view) || a.i - b.i)
    .map((s) => s.slide);
}

/**
 * @param tiles the species' published tile specimens, or null when it has none
 *   (`high_res_available` false). An EMPTY array is a tiled species with nothing to
 *   show — `high_res_available` alone is what src/species/species.njk branches on — and
 *   then every catalogued row is uncovered and renders, so the page is not blank.
 */
export function pickAccountPhotos<T extends Weighted & SpecimenView, S extends TileSpecimenLike = TileSpecimenLike>(
  rows: readonly T[],
  tiles: readonly S[] | null,
): AccountDisplay<T, S> {
  if (tiles !== null) {
    const coverage = tileCoverage(tiles);
    const uncovered = rows.filter((row) => tileOutcome(row, coverage) === 'uncovered');
    const pairs = tiles.map((tile) => ({ tile, row: soleCoveredRow(tile, rows) }));
    const photos = orderByWeight(uncovered);
    return { mode: 'tiles', tiles: pairs, photos, slides: orderSlides(pairs, photos) };
  }
  if (rows.length === 0) return { mode: 'none', photos: [], slides: [] };
  const photos = orderByWeight(rows);
  return { mode: 'photos', photos, slides: photos.map((photo) => ({ kind: 'photo' as const, photo })) };
}

/**
 * The Browse species card: the lowest-weight non-ventral photograph.
 *
 * Tiles are a FALLBACK here, the opposite of the account — a species with no images.csv
 * row at all still gets a thumbnail from the high-res manifest (#84), and `images.csv`
 * rows win whenever both exist. The fallback row is supplied by the caller because only
 * it can build one; this function just declines to look past what it was given.
 */
export function pickCardPhoto<T extends Weighted & Viewed>(rows: readonly T[]): T | null {
  return orderByWeight(rows.filter((r) => !isVentral(r.view)))[0] ?? null;
}

/**
 * The Browse genus strip: up to four photographs taken across the WHOLE genus by weight —
 * not one per species.
 *
 * This is the rule that no per-species model predicts, and the one that made three
 * attempts at the hidden-images report wrong: a species can put a second photograph on
 * `/browse/` that nothing keyed by species accounts for (the *Phyllodesma coturnix*
 * dorsal, the case the curator asked about by name).
 *
 * Excludes ventral rows, like every Browse rule. Its only caller feeds it rows a SQL
 * `NON_VENTRAL_SQL` filter has already removed, so this changes nothing today — but a
 * Browse picker that leaves the Browse rule to its caller is one refactor away from
 * putting an underside shot in a genus strip, and `pickCardPhoto` beside it does not.
 *
 * `key` identifies a candidate for de-duplication — a filename, or a tile thumbnail path
 * for the synthetic high-res fallback rows, which have no filename. A ventral row is
 * dropped BEFORE it claims a key, so it cannot suppress a duplicate that would be shown.
 */
export function pickGenusStrip<T extends Weighted & Viewed>(
  speciesSlugs: readonly string[],
  bySpeciesSlug: Readonly<Record<string, readonly T[]>>,
  key: (row: T) => string,
  limit: number = STRIP_SIZE,
): T[] {
  const seen = new Set<string>();
  const candidates: T[] = [];
  for (const slug of speciesSlugs) {
    for (const row of bySpeciesSlug[slug] ?? []) {
      if (isVentral(row.view)) continue;
      const k = key(row);
      if (seen.has(k)) continue;
      seen.add(k);
      candidates.push(row);
    }
  }
  return orderByWeight(candidates).slice(0, limit);
}

/**
 * The Browse tribe / subfamily / family strips: the FIRST image of each genus strip below
 * them, in tree order, until four. A different rule from the genus strip one level down,
 * which is why this repo has six surfaces and seven rules.
 */
export function pickHigherStrip<T>(genusStrips: readonly (readonly T[])[], limit: number = STRIP_SIZE): T[] {
  const images: T[] = [];
  for (const strip of genusStrips) {
    if (images.length >= limit) break;
    if (strip.length > 0) images.push(strip[0]!);
  }
  return images.slice(0, limit);
}

/**
 * An Identify card: the lowest-weight photograph, ventral INCLUDED.
 *
 * Identify reaches only the species the Lucid key matrix carries, so a species with a
 * page and no key entry has no card here at all — a fact no rule about `images.csv` can
 * express, and the caller's business.
 */
export function pickIdentifyPhoto<T extends Weighted>(rows: readonly T[]): T | null {
  return orderByWeight(rows)[0] ?? null;
}

/**
 * A similar-species thumbnail: the lowest-weight photograph, ventral included, tiles
 * ignored. Rendered on OTHER species' pages — the ones naming this species in
 * `similar_species` — which is why a photograph can be invisible on its own account and
 * still be on the site.
 */
export function pickSimilarPhoto<T extends Weighted>(rows: readonly T[]): T | null {
  return orderByWeight(rows)[0] ?? null;
}

/**
 * The share / Open Graph image: a tile thumbnail when the species is tiled, else the
 * lowest-weight catalogued photograph, else the site share card (ADR 0021).
 *
 * `prefers`, not `replaces`: unlike the account, a tiled species with no usable tile still
 * falls back to its photographs rather than showing nothing.
 */
export function pickSharePhoto<T extends Weighted>(
  rows: readonly T[],
  tileThumbnail: string | null,
): { kind: 'tile'; tile: string } | { kind: 'photo'; photo: T } | { kind: 'none' } {
  if (tileThumbnail) return { kind: 'tile', tile: tileThumbnail };
  const photo = orderByWeight(rows)[0];
  return photo ? { kind: 'photo', photo } : { kind: 'none' };
}
