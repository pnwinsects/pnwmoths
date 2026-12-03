// The advisory reports listed at /curation/ (issue #332).
//
// ONE manifest, two consumers: src/curation/index.njk renders it, and
// scripts/copy-curation-reports.ts copies the files it names into _site/curation/.
// They must not drift — a report listed but not copied is a 404 on the page, and a
// report copied but not listed is a file nobody knows exists. Both read this array,
// and `href` is DERIVED from `source` rather than restated, so the link and the copy
// destination are the same string by construction.
//
// Every report here is advisory: it reports a disagreement or a gap for a human to
// judge, and nothing in the build reads it back. That is why the page exists at all —
// a report nobody can reach has not been made.
//
// Adding a report: add an entry, and if its source is a repo file, that is all — the
// copy step picks it up. Keep `question` in the curator's terms, not the pipeline's.
//
// Only list a report whose rows are REAL FINDINGS. `data/records-bad.csv` is not here
// and must not be added: nothing writes it, and scripts/build-data.test.ts copies it in
// as records.csv to exercise the validation-failure path. Its five rows are invented
// ("J. Smith", "Test", `nonexistent-species`). Listed under "which records were
// rejected" it would send the curator to inspect fixtures. See issue #334.
import { basename } from 'node:path';

/** Who a report is addressed to. Drives the ordering and the two sections on the page. */
export type ReportAudience = 'curation' | 'engineering';

/** One place a report's findings can be read. Usually a file; occasionally not. */
export interface ReportFile {
  /**
   * Repo-relative path copied into `_site/curation/` by the build, or null when a
   * build step already writes the file into `_site/` under its own name — and also
   * null for an `external` destination, which is not a file at all.
   */
  source: string | null;
  /**
   * Where to read it. Site-absolute (before `pathPrefix`) unless `external`, in which
   * case it is an off-site URL and must NOT take the `| url` filter.
   */
  href: string;
  /** The link text: a filename, or a description of the destination. */
  label: string;
  /** True when `href` leaves this site. */
  external?: boolean;
}

/** Background reading for a report — an ADR, a runbook, an issue. */
export interface ReportReference {
  label: string;
  /** Repo-relative path (rendered as a GitHub blob link) or an absolute URL. */
  url: string;
}

export interface CurationReport {
  /** Stable id; also the heading anchor on /curation/. */
  id: string;
  title: string;
  audience: ReportAudience;
  /** The single question this report answers, phrased as a question. */
  question: string;
  /** What one row is, and what to look at first. */
  body: string;
  /** What produces it, and how often. */
  regenerated: string;
  files: ReportFile[];
  see: ReportReference[];
}

/** A report file copied out of the repo into `_site/curation/`. */
function fromRepo(source: string): ReportFile {
  const name = basename(source);
  return { source, href: `/curation/${name}`, label: name };
}

/** A report file a build step already emits into `_site/`, linked where it lands. */
function alreadyEmitted(href: string): ReportFile {
  return { source: null, href, label: basename(href) };
}

/**
 * A report whose findings land somewhere other than a file in this build — today,
 * only the link-rot issue. Nothing is copied; the page links out.
 */
function offSite(href: string, label: string): ReportFile {
  return { source: null, href, label, external: true };
}

/**
 * Curator-facing reports first, then engineering ones; within each group, most
 * likely to need an answer first. The page renders them in exactly this order.
 */
const reports: CurationReport[] = [
  {
    id: 'hidden-images',
    title: 'Hidden photographs: catalogued images their species account does not show',
    audience: 'curation',
    question: 'Which photographs are catalogued and on the CDN but do not appear on their species account, and where are they still shown?',
    body: 'One row per catalogued photograph that its <strong>species account</strong> does not display, with a direct link to the image so it can be looked at without a login. Read <code>cause</code> first, then <code>displayed_as</code> — the account is not the only place a photograph appears, and the Browse tree, Identify cards and similar-species thumbnails all read the catalogue directly without consulting tiles. A blank <code>displayed_as</code> means the photograph appears nowhere on the site at all, and those rows sort first within each cause. <code>unmatchable-by-tiles</code> is the one to act on: the species has high-resolution tiles, and the row has a blank <code>specimen</code> or a blank <code>view</code> cell, so the account cannot tell whether a tile already shows that photograph and hides it rather than risk a duplicate — fill in the blank cell and it will either appear beside the tiles or be superseded by one. (A view tiles never have, such as <code>lateral</code>, is not unmatchable; the account shows it.) (A row that <em>can</em> be matched and that no tile covers is displayed on the account and is not in this report at all — the <em>Phyllodesma coturnix</em> ventral used to be the example of a photograph that appeared nowhere, before the account started showing such rows beside its tiles.) <code>family-withheld</code> and <code>species-unpublished</code> are whole species that build no page at all. <code>superseded-by-tiles</code>, the bulk of the file, is the uninteresting case kept for completeness: the same specimen and view <em>is</em> published, as a better tile. <code>filename_name_differs</code> flags a photograph filed under one name whose filename carries another — the trace of a rename or a merge, and the fastest way to the interesting rows.',
    regenerated: 'Manually: <code>npm run report:hidden-images</code>. No build required — where each photograph is shown comes from the display index (<code>src/_lib/photo-display-index.ts</code>), which the <code>build:check-display-index</code> gate checks against the emitted HTML on every build. Its <code>cdn_status</code> column is only as fresh as the CDN inventory beside it, so run <code>npm run cdn:inventory</code> first if that column matters.',
    files: [fromRepo('data/hidden-images-report.csv')],
    see: [
      { label: 'Issue #299', url: 'https://github.com/pnwinsects/pnwmoths/issues/299' },
      { label: 'ADR 0013 — high-resolution tiles', url: 'docs/adr/0013-highres-osd-dzi.md' },
      { label: 'ADR 0015 — data-driven gating', url: 'docs/adr/0015-data-driven-gating.md' },
    ],
  },
  {
    id: 'records-out-of-bounds',
    title: 'Records held off the map: coordinates outside the site’s bounds',
    audience: 'curation',
    question: 'Which occurrence records are held off the site because their coordinates fall outside the area it maps, and should any of them be published?',
    body: 'One row per record in <code>data/records.csv</code> whose coordinates fall outside the publishing bounds (latitude 41–61° N, longitude 104–139° W), with its <code>record_id</code>. <code>beyond</code> says which edge it lies past. These coordinates are plausible, not typos — a coordinate outside the region entirely fails the build instead — so whether they belong on the site is a coverage question. Since the curator&rsquo;s rulings on #367 the bounds take in all of Montana and a degree of latitude past the region to the south and north, so a held record can only lie in a narrow strip <code>west</code> of 139° W or <code>east</code> of Montana, and the report is usually empty. A ruling removes a row by changing the data: correct the coordinates, widen the bounds, or delete the record, and write the ruling in the curation log.',
    regenerated: 'Every build (<code>npm run build:records-out-of-bounds</code>), from the committed records. Nothing in it is edited by hand.',
    files: [alreadyEmitted('/records-out-of-bounds.csv')],
    see: [
      { label: 'ADR 0047 — out-of-bounds records are held in records.csv', url: 'docs/adr/0047-out-of-bounds-records-held-in-records-csv.md' },
      { label: 'Issue #367 — Montana east of 110° W and the southern border records, published', url: 'https://github.com/pnwinsects/pnwmoths/issues/367' },
    ],
  },
  {
    id: 'cdn-inventory',
    title: 'CDN inventory: objects nothing accounts for',
    audience: 'curation',
    question: 'Which photographs are on the CDN that the catalogue does not know about, and which catalogued photographs are not on the CDN?',
    body: 'One row per finding, in both directions. An unaccounted-for object is usually a photograph that was uploaded and never registered in <code>data/images.csv</code> — it exists, nothing shows it, and only the curator can say which species it belongs to. A missing object is the opposite: a row the site trusts, pointing at nothing. The <code>shape</code> column groups findings by kind; <code>detail</code> says what was expected.',
    regenerated: 'Manually, by a maintainer: <code>npm run cdn:inventory</code>. Needs the storage-zone password and the network, so it is not part of the build. Nothing in it is ever acted on automatically — no build reads it, and nothing deletes from the zone.',
    files: [fromRepo('data/cdn-inventory-report.csv')],
    see: [
      { label: 'ADR 0036 — CDN inventory by accountability', url: 'docs/adr/0036-cdn-inventory-by-accountability.md' },
      { label: 'Runbook: auditing the CDN', url: '_instructions/AUDITING_THE_CDN.md' },
      { label: 'Issue #277', url: 'https://github.com/pnwinsects/pnwmoths/issues/277' },
    ],
  },
  {
    id: 'cdn-duplicates',
    title: 'CDN duplicates: the same photograph stored twice',
    audience: 'curation',
    question: 'Which photographs exist under more than one path on the CDN, and is the copy still in use the right one?',
    body: 'Rows are grouped by SHA256, so every row in a group is byte-identical to the others — the same photograph, not two photographs of the same specimen. These accumulate because genus renames and slug fixes copy an image to its new home and never delete the old one. <code>accounted_by</code> says which copy the site actually uses; the rest are leftovers awaiting a ruling.',
    regenerated: 'Manually, alongside the inventory: <code>npm run cdn:inventory</code>.',
    files: [fromRepo('data/cdn-duplicates-report.csv')],
    see: [
      { label: 'ADR 0036 — CDN inventory by accountability', url: 'docs/adr/0036-cdn-inventory-by-accountability.md' },
      { label: 'ADR 0008 — deploys are additive and never delete', url: 'docs/adr/0008-deploy-bunny-additive.md' },
    ],
  },
  {
    id: 'species-audit',
    title: 'Species audit: what each species has, and whether it is published',
    audience: 'curation',
    question: 'For every species in the catalogue — does it have occurrence records, is its page published, and is it reachable through Identify?',
    body: 'One row per species in <code>data/species.csv</code>, with three flags reconciling four separate sources. <code>has_records</code> is true if any occurrence record joins to it; <code>visible</code> is true if its family is neither withheld nor blank and it is not on the deny-list; <code>in_key</code> is true if the identification key can reach it. The interesting rows are the mixed ones — a published species with no records, or a species with plenty of records that Identify cannot reach.',
    regenerated: 'Every build (<code>npm run build:species-audit</code>), from the committed data.',
    files: [alreadyEmitted('/species-audit.csv')],
    see: [
      { label: 'ADR 0015 — data-driven gating', url: 'docs/adr/0015-data-driven-gating.md' },
    ],
  },
  {
    id: 'key-template',
    title: 'Identification key template: species the key does not score yet',
    audience: 'curation',
    question: 'Which species do we hold that Identify cannot find, and what are their character states?',
    body: 'A spreadsheet with one row per species the identification key does not score yet and one column per character-state, laid out like the key\'s own scores (<code>data/key-scores.csv</code>) but without the Distribution and Seasonality columns: the key fills those in from each species\' records. Published species come first, then the withheld Geometridae, each group in checklist order. Open it in Excel, put a <code>1</code> in every cell that applies to the species and leave the rest blank (visitors still see a species whose question you left blank), delete or ignore the rows you do not get to, save as <strong>CSV UTF-8</strong>, and attach it to an issue. A maintainer merges it with <code>npm run key:merge</code>; rows with no <code>1</code>s are skipped, and species the key already scores are never overwritten.',
    regenerated: 'Every build (<code>npm run build:key</code>), from the committed key scores and species list, so a species leaves the template as soon as its scores are merged.',
    files: [fromRepo('data/key-template.csv')],
    see: [
      { label: 'Runbook: adding species to the key', url: '_instructions/ADDING_SPECIES_TO_KEY.md' },
      { label: 'ADR 0048 — the key is scored one species per row', url: 'docs/adr/0048-key-scores-one-row-per-species.md' },
      { label: 'ADR 0055 — Distribution and Seasonality come from the records', url: 'docs/adr/0055-key-distribution-and-seasonality-from-records.md' },
      { label: 'Issue #390', url: 'https://github.com/pnwinsects/pnwmoths/issues/390' },
    ],
  },
  {
    id: 'key-unsupported-answers',
    title: 'Identification key: old place and month answers no record backs up',
    audience: 'curation',
    question: 'Which states, ecoregions and months does the old key give a species that none of its records on the site supports, and which of them are right?',
    body: 'A spreadsheet with one row per answer: the species, the question (state or province, ecoregion, or month), the old key\'s answer, how many records the species has on the site, the answers those records do give for the same question, and a link to the species page, whose map and flight chart show the records. For example, the old key says <em>Malacosoma disstria</em> flies in February, and its records give May to September and November. Today Identify still uses every one of these answers. You ruled that they go unless you mark them as right (#397), so open it in Excel, put <code>yes</code> in the <code>keep</code> column of each answer that is right, save as <strong>CSV UTF-8</strong>, and attach it to issue #397. Rows you leave blank will be dropped from the key. A missing place or month can also be fixed by adding a record, which then shows on the map too.',
    regenerated: 'Every build (<code>npm run build:key</code>), from the committed key scores and the records, so an answer leaves the list as soon as a record backs it up.',
    files: [fromRepo('data/key-unsupported-answers.csv')],
    see: [
      { label: 'Curation log C-045 — the ruling', url: 'docs/curation-log.md' },
      { label: 'ADR 0055 — Distribution and Seasonality come from the records', url: 'docs/adr/0055-key-distribution-and-seasonality-from-records.md' },
      { label: 'Issue #397', url: 'https://github.com/pnwinsects/pnwmoths/issues/397' },
    ],
  },
  {
    id: 'key-scores',
    title: 'Identification key scores: what the key has been told by hand',
    audience: 'curation',
    question: 'How is each species we have already scored in the identification key described, state by state?',
    body: 'The live scores behind Identify: one row per species and one column per character-state, in the same layout as the key template, so a row can be copied to a new species. A <code>1</code> means the species has that state; a blank means nobody has said. When you score a species on a question, mark every state that applies to it: a visitor who picks a state you left blank will not see the species, unless you left the whole question blank. Identify also gives each species the states, ecoregions and months of its own records, on top of any <code>1</code>s here; those come from the records shown on the species page\'s map and flight chart, and are not in this file.',
    regenerated: 'Committed by hand: it changes when a maintainer merges a filled-in template or corrects a cell.',
    files: [fromRepo('data/key-scores.csv')],
    see: [
      { label: 'Runbook: adding species to the key', url: '_instructions/ADDING_SPECIES_TO_KEY.md' },
      { label: 'ADR 0048 — the key is scored one species per row', url: 'docs/adr/0048-key-scores-one-row-per-species.md' },
      { label: 'ADR 0055 — Distribution and Seasonality come from the records', url: 'docs/adr/0055-key-distribution-and-seasonality-from-records.md' },
      { label: 'Issue #390', url: 'https://github.com/pnwinsects/pnwmoths/issues/390' },
    ],
  },
  {
    id: 'key-coverage',
    title: 'Identification key coverage: key species with no page',
    audience: 'curation',
    question: 'Which species in the Lucid key have no species account on this site?',
    body: 'A JSON summary: how many of the key\'s binomials matched a species page, and the full list of those that did not, each with the slug that was tried and why the match failed. An unmatched binomial is excluded from Identify\'s results but its key data is kept, so adding the page is enough to bring it back — no key edit is needed. Most entries are names the site spells differently, or species the site does not yet carry.',
    regenerated: 'Every build (<code>npm run build:key</code>), from the committed key source.',
    files: [fromRepo('data/key-coverage-report.json')],
    see: [
      { label: 'ADR 0012 — Identify is a static key', url: 'docs/adr/0012-identify-static-key.md' },
    ],
  },
  {
    id: 'inat-sync',
    title: 'iNaturalist sync: observations that were not imported',
    audience: 'curation',
    question: 'Which observations in the PNWMoths iNaturalist project did the last sync decline to import, and why?',
    body: 'One row per observation the sync considered and did not admit, with its <code>outcome</code> and a link to the observation. Reasons include an identification the catalogue does not carry, a record already curated by hand, and coordinates the project obscures. Rewritten in full every run, so it always describes the most recent sync and nothing earlier.',
    regenerated: 'Manually, when the project is synced: <code>npm run inat:sync</code>.',
    files: [fromRepo('data/inat-sync-report.csv')],
    see: [
      { label: 'ADR 0026 — iNaturalist project sync', url: 'docs/adr/0026-inaturalist-project-sync.md' },
      { label: 'Runbook: syncing iNaturalist', url: '_instructions/SYNCING_INATURALIST.md' },
    ],
  },
  {
    id: 'mpg-2025-differences',
    title: 'MPG 2025: where the catalogue differs from MPG’s 2025 checklist',
    audience: 'engineering',
    question: 'Where do our species names, checklist numbers and placements differ from MPG’s 2025 update, which the curator has made the default authority?',
    body: 'One row per difference between a species in <code>data/species.csv</code> and its row in MPG’s 2025 list. Filter by <code>field</code>: <code>genus</code> and <code>epithet</code> are renames, <code>family</code>, <code>subfamily</code> and <code>tribe</code> are placements, <code>number</code> is a checklist number that differs from MPG’s, and <code>number-of-another-species</code> is a number we hold that MPG gives a different species, which can follow a split. The curator ruled (C-046, C-047) that these are changed to match MPG without asking him one by one, except where the curation log records an exception. A row with a filled <code>ruling</code> is such an exception, kept as it is: <em>Catocala cleopatra</em> (C-025) and <em>Perizoma</em> in Euphyiini (C-043) are two. The rows with a blank <code>ruling</code> are the work still to do. The two number fields are empty once MPG’s numbers have been written into the catalogue; curation-log entry C-047 lists what changed. <code>authority</code> rows follow the same rule since C-048; the one left is <em>Catocala cleopatra</em>, which MPG holds under another name. <code>unmatched</code> rows are mostly provisional names, which MPG will never hold. <code>shown</code> says whether the site publishes the species today.',
    regenerated: 'Manually: <code>npm run report:mpg-2025</code>, after any change to <code>data/species.csv</code>. When MPG publishes a new workbook, convert it first with <code>node scripts/convert-mpg-xlsx.ts &lt;workbook&gt;.xlsx</code>, because the report reads the converted CSV, not the workbook. No build required.',
    files: [fromRepo('data/mpg-2025-differences.csv')],
    see: [
      { label: 'ADR 0061 — the 2025 list beside the 2023 list', url: 'docs/adr/0061-mpg-2025-list-kept-beside-2023.md' },
      { label: 'ADR 0062 — checklist order and numbers from the 2025 list', url: 'docs/adr/0062-checklist-order-reads-mpg-2025.md' },
      { label: 'Curation log C-046', url: 'docs/curation-log.md' },
      { label: 'Issue #418', url: 'https://github.com/pnwinsects/pnwmoths/issues/418' },
    ],
  },
  {
    id: 'records-district-audit',
    title: 'District audit: stated county against derived district',
    audience: 'engineering',
    question: 'Where does the county someone typed on a record disagree with the district its coordinates fall in?',
    body: 'One row per occurrence record, comparing the human-entered county (resolved to a district) against the district derived from the record\'s coordinates. Rows are sorted worst-first by tier: <code>far-mismatch</code>, then <code>adjacent-and-close</code>, then <code>outside-all-boundaries</code>, then <code>same</code>. A mismatch never fails the build — it is a disagreement between two fallible sources, not an error. The summary JSON carries the per-tier counts.',
    regenerated: 'Every build (<code>npm run build:records-district-audit</code>), from the committed records and the committed derived-district artifact.',
    files: [
      alreadyEmitted('/records-district-audit.csv'),
      alreadyEmitted('/records-district-audit-summary.json'),
    ],
    see: [
      { label: 'ADR 0014 — districts are derived offline and written back', url: 'docs/adr/0014-districts-offline-writeback.md' },
      { label: 'Runbook: assigning districts', url: '_instructions/ASSIGNING_DISTRICTS.md' },
    ],
  },
  {
    id: 'coord-fill',
    title: 'Coordinate district fill: what the last fill decided',
    audience: 'engineering',
    question: 'For each record whose district was filled from its coordinates, what was decided and how far off was it?',
    body: 'One row per record the fill examined, whatever the outcome — <code>assigned-contained</code>, <code>assigned-fallback</code>, <code>unassigned</code>, and the two no-coordinate cases. <code>district_id_before</code> and <code>district_id_after</code> show what changed; <code>distance_km</code> shows how far outside a boundary a fallback assignment had to reach. Curator-entered values are never overwritten, so a row with an unchanged <code>district_id</code> means the fill deferred.',
    regenerated: 'Manually, when records are added: <code>node scripts/fill-district-from-coords.ts</code>. Committed with the records it changed.',
    files: [fromRepo('data/coord-fill-report.csv')],
    see: [
      { label: 'Runbook: assigning districts', url: '_instructions/ASSIGNING_DISTRICTS.md' },
    ],
  },
  {
    id: 'legacy-rejoin',
    title: 'Legacy county rejoin: filling blank counties from the old site',
    audience: 'engineering',
    question: 'Which blank county fields did the legacy backfill fill, and from what?',
    body: 'One row per record the backfill examined — around 95,000 of them, so this is a large file. <code>county_before</code> and <code>county_after</code> show what was filled, and <code>outcome</code> says whether the legacy site could be matched at all. Only previously-blank counties were filled; anything a curator had entered was left alone.',
    regenerated: 'Manually, and rarely: <code>node scripts/backfill-legacy-county.ts</code>. In practice this is a historical record of a one-off backfill.',
    files: [fromRepo('data/legacy-rejoin-report.csv')],
    see: [
      { label: 'Runbook: assigning districts', url: '_instructions/ASSIGNING_DISTRICTS.md' },
    ],
  },
  {
    id: 'legacy-referral-sources',
    title: 'Legacy-link outreach: sites still linking to retired WWU URLs',
    audience: 'engineering',
    question: 'Which external sites still send readers to the retired moth URLs, and which old paths do they use?',
    body: 'A rolling 30-calendar-day report ranking external referring domains observed on initial legacy-host 301 requests, with their most-requested old paths. It separates missing and internal referrers from excluded assets, probes and recognized automation, and states how many days have actually been collected. Review about a month of new evidence alongside backlink research before contacting site maintainers. Requests are not verified people; referrers may be absent or forged.',
    regenerated: 'Nightly, from the existing Bunny access-log collection, then rendered on every site build. Collection is prospective; old daily files are unmeasured, not zero traffic.',
    files: [{ source: null, href: '/analytics/#legacy-referral-sources', label: 'Sites linking to retired WWU URLs' }],
    see: [
      { label: 'ADR 0057 - legacy-link outreach report', url: 'docs/adr/0057-legacy-referral-outreach-report.md' },
      { label: 'Contributor guide', url: 'CONTRIBUTING.md' },
    ],
  },
  {
    id: 'link-rot',
    title: 'Link rot: external links that have stopped working',
    audience: 'engineering',
    question: 'Which links out of this site are broken, and broken for real rather than for one run?',
    body: 'A URL is listed only after failing <strong>two consecutive weekly runs</strong>, because a check running from a GitHub runner cannot tell a dead link from a host that refuses that network — and a report carrying that noise gets closed unread, which is the same outcome as no report at all. Single-run failures sit in a collapsed section marked as needing no action. The issue closes itself when the links recover, so no open issue means nothing is broken. <strong>Scope:</strong> this covers the ~35 links in site prose and templates. The 2,400-odd per-species reference links in <code>data/species-links.csv</code> — Moth Photographers Group, BugGuide, BAMONA — are excluded from every check because those hosts rate-limit, and a handful of institution and government hosts are excluded for the same reason the two-strike rule exists. Those go unchecked.',
    regenerated: 'Weekly, 09:00 UTC Monday, by <code>.github/workflows/link-rot.yml</code>. The raw checker output is deliberately not published: it is the noisy artifact the two-strike rule exists to filter, and it reports to a place with no owner.',
    files: [offSite('https://github.com/pnwinsects/pnwmoths/issues?q=is%3Aissue+label%3Alink-rot', 'the “Broken external links” issue')],
    see: [
      { label: 'ADR 0028 — link rot goes to a self-closing issue', url: 'docs/adr/0028-link-rot-reporting.md' },
      { label: 'ADR 0027 — no link-check cache', url: 'docs/adr/0027-no-link-check-cache.md' },
    ],
  },
];

/** Every report, curator-facing first. Consumed by src/curation/index.njk. */
export const curationReports: CurationReport[] = reports;

/** One copy instruction: repo-relative source, `_site`-relative destination. */
export interface CopyInstruction {
  source: string;
  /** `_site`-relative, i.e. the `href` without its leading slash. */
  dest: string;
}

/**
 * The files scripts/copy-curation-reports.ts must place into `_site/`. Files a build
 * step already emits into `_site/` are excluded — they are linked where they land.
 */
export function copyPlan(): CopyInstruction[] {
  return reports
    .flatMap((report) => report.files)
    .filter((file): file is ReportFile & { source: string } => file.source !== null)
    .map((file) => ({ source: file.source, dest: file.href.replace(/^\//, '') }));
}

/** The shape `curationReports` takes in a template. */
export interface CurationReportGroups {
  /** Every report, manifest order. */
  all: CurationReport[];
  /** Reports needing the curator's judgement. */
  curation: CurationReport[];
  /** Reports for whoever maintains the data. */
  engineering: CurationReport[];
}

/**
 * Group by audience HERE rather than in the template.
 *
 * Nunjucks' `selectattr` is not Jinja's: it accepts a test name and arguments and
 * then ignores them, filtering on the truthiness of the attribute alone. So
 * `selectattr('audience', 'equalto', 'curation')` returns EVERY report that has a
 * non-empty `audience` — which is all of them. It fails silently and looks right
 * until you count the sections. See docs/lessons-learned.md.
 */
export function groupByAudience(input: CurationReport[] = reports): CurationReportGroups {
  return {
    all: input,
    curation: input.filter((report) => report.audience === 'curation'),
    engineering: input.filter((report) => report.audience === 'engineering'),
  };
}

/** Eleventy global data: `curationReports` in templates. */
export default function (): CurationReportGroups {
  return groupByAudience();
}
