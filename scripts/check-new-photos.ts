// scripts/check-new-photos.ts
// Pull request check: hard-fails (exit 1) when a photograph the pull request adds
// to data/images.csv or data/glossary.csv is not on the CDN (#506).
// Run via: npm run verify:new-photos (needs network and `origin/main`).
//
// It asks the CDN for the original file only. The derivatives the pages show are
// checked offline, against data/image-derivatives.csv, by check-derivatives.ts
// (ADR 0022). The full catalogue is not requested here, only what is new.
//
// "New" means an address that no row had at the merge base with `origin/main`.
// So a row whose filename or cdn_folder changed is checked, and a row whose other
// cells changed is not. A species rename is not either, because it leaves the
// photograph's address as it was (ADR 0054).
//
// A request passes only on a 2xx status. A 429, a 5xx, a timeout or a network
// error is tried again up to three times and then fails, because none of them
// shows that the photograph is there. Any other status fails at once.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { parse } from 'csv-parse/sync';
import { sourceUrl } from '../src/_lib/derivative-url.ts';
import { photoPath } from '../src/_lib/photo-path.ts';

/** Public constant, not a secret and not an env var — see CLAUDE.md. */
const CDN_BASE_URL = 'https://moths.pnwinsects.org';
const BASE_REF = 'origin/main';
const TIMEOUT_MS = 20_000;
/** The wait before each further try, so there are as many retries as entries. */
const RETRY_DELAYS_MS = [1_000, 2_000, 4_000];
const CONCURRENT_REQUESTS = 8;

/** The text of the two CSV files that name photographs. */
export interface PhotoFiles {
  images: string;
  glossary: string;
}

/** Ask for one address and resolve to the HTTP status; reject if there is no response. */
export type Request = (url: string) => Promise<number>;

export interface Failure {
  url: string;
  reason: string;
}

// A renamed or missing column would otherwise leave no rows to check, and pass.
function rows(csv: string, file: string, columns: readonly string[]): Array<Record<string, string>> {
  const [header = [], ...records] = parse(csv, { skip_empty_lines: true }) as string[][];
  for (const column of columns) {
    if (!header.includes(column)) throw new Error(`${file} has no "${column}" column`);
  }
  return records.map((record) => Object.fromEntries(header.map((name, i) => [name, record[i] ?? ''])));
}

/** The address of every original photograph the two files name, without repeats. */
export function photoAddresses(files: PhotoFiles): Set<string> {
  const paths: string[] = [];
  for (const row of rows(files.images, 'data/images.csv', ['species_slug', 'filename', 'cdn_folder'])) {
    const { species_slug = '', filename = '', cdn_folder } = row;
    if (filename) paths.push(photoPath({ species_slug, filename, cdn_folder }));
  }
  for (const { image_filename } of rows(files.glossary, 'data/glossary.csv', ['image_filename'])) {
    if (image_filename) paths.push(`glossary/${image_filename}`);
  }
  return new Set(paths.map((path) => sourceUrl(CDN_BASE_URL, path)));
}

/** Why the address could not be shown to exist, or null when it answered with success. */
export async function checkAddress(
  url: string,
  request: Request,
  wait: (ms: number) => Promise<unknown> = delay,
): Promise<string | null> {
  for (let attempt = 0; ; attempt++) {
    let reason: string;
    try {
      const status = await request(url);
      if (status >= 200 && status < 300) return null;
      reason = `status ${status}`;
      if (status !== 429 && status < 500) return reason;
    } catch (error) {
      reason = error instanceof Error ? error.message : String(error);
    }
    const pause = RETRY_DELAYS_MS[attempt];
    if (pause === undefined) return `${reason}, after ${attempt + 1} tries`;
    await wait(pause);
  }
}

export interface CheckOptions {
  /** The files at the merge base. */
  base: PhotoFiles;
  /** The files as the pull request leaves them. */
  head: PhotoFiles;
  request: Request;
  wait?: (ms: number) => Promise<unknown>;
}

/** Request every address that `head` names and `base` does not. */
export async function checkNewPhotos(
  { base, head, request, wait }: CheckOptions,
): Promise<{ checked: string[]; failures: Failure[] }> {
  const before = photoAddresses(base);
  const checked = [...photoAddresses(head)].filter((url) => !before.has(url));
  const failures: Failure[] = [];
  const queue = [...checked];
  const worker = async (): Promise<void> => {
    for (let url = queue.shift(); url !== undefined; url = queue.shift()) {
      const reason = await checkAddress(url, request, wait);
      if (reason !== null) failures.push({ url, reason });
    }
  };
  await Promise.all(Array.from({ length: CONCURRENT_REQUESTS }, worker));
  failures.sort((a, b) => a.url.localeCompare(b.url));
  return { checked, failures };
}

const head: Request = async (url) =>
  (await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(TIMEOUT_MS) })).status;

function git(...args: string[]): string {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

async function main(): Promise<void> {
  const mergeBase = git('merge-base', BASE_REF, 'HEAD').trim();
  const { checked, failures } = await checkNewPhotos({
    base: {
      images: git('show', `${mergeBase}:data/images.csv`),
      glossary: git('show', `${mergeBase}:data/glossary.csv`),
    },
    head: {
      images: readFileSync('data/images.csv', 'utf8'),
      glossary: readFileSync('data/glossary.csv', 'utf8'),
    },
    request: head,
  });

  console.log(
    `[check-new-photos] ${checked.length} new photograph address(es) requested ` +
    `(compared with ${mergeBase.slice(0, 7)}, the merge base with ${BASE_REF}).`,
  );
  if (failures.length > 0) {
    console.error(
      `[check-new-photos] FAIL: ${failures.length} of them did not answer with success:\n` +
      failures.map((f) => `  ${f.url} (${f.reason})`).join('\n') +
      '\nUpload each file, or correct its row. See _instructions/UPLOADING_IMAGES.md.',
    );
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
