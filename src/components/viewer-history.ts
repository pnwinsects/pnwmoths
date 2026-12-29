// The full-size photo viewer is open exactly when the current history entry says so
// (ADR 0067). The entry says so by naming, under one key of its state, the slideshow and
// the photograph it shows. Other modules keep their own keys in the same state
// (back-scroll.ts keeps the scroll position), so writing this key keeps every other one.

const KEY = 'pnwmViewer';

/**
 * The position in its slideshow of the photograph this history entry has open in the
 * viewer of the slideshow for `slug`, or null if it has no viewer open there.
 */
export function viewerPhoto(state: unknown, slug: string): number | null {
  if (!state || typeof state !== 'object') return null;
  const marker: unknown = Reflect.get(state, KEY);
  if (!marker || typeof marker !== 'object' || Reflect.get(marker, 'slug') !== slug) return null;
  const photo: unknown = Reflect.get(marker, 'photo');
  return typeof photo === 'number' && Number.isInteger(photo) && photo >= 0 ? photo : null;
}

/** The state of an entry with the viewer open: whatever is there already, plus the photograph. */
export function withViewerPhoto(state: unknown, slug: string, photo: number): Record<string, unknown> {
  return { ...(state && typeof state === 'object' ? state : {}), [KEY]: { slug, photo } };
}
