// View transitions: the browser takes a picture of the page before a change and after
// it, and animates between the two. Two uses here:
//
// 1. On /identify/, a change of selection moves the result cards that stay to their new
//    places, shrinks away the ones that leave and grows in the ones that arrive
//    (withViewTransition, called from pnwm-identify).
// 2. Between pages (the opt-in is `@view-transition` in theme.css), a species' name moves
//    from its card on /identify/ into the species page's heading, and Back moves it back
//    (the pageswap and pagereveal listeners below).
//
// Every name is set from here or from theme.css, never from a component's shadow root:
// Firefox and Safari ignore a name set inside one (SalishSea.io found this in Dec 2026).
// pnwm-identify and key-results-grid draw into the page itself, so this is not a limit.
//
// Nothing here runs under prefers-reduced-motion: reduce, or in a browser without the API.

/** The name the species page's heading carries in theme.css. */
export const SPECIES_NAME = 'species-name';

/** True when the browser has same-page view transitions and the reader has not asked for less motion. */
export function canTransition(): boolean {
  return typeof document !== 'undefined'
    && typeof document.startViewTransition === 'function'
    && !matchMedia('(prefers-reduced-motion: reduce)').matches;
}

let running: ViewTransition | null = null;

/**
 * Run `update` as a view transition, or simply run it where transitions are off.
 *
 * `before` runs just before the browser takes its picture of the old state, to name the
 * elements that should move; `update` must resolve only once the page shows the new
 * state (Lit draws after a delay, so await the components' updateComplete). It is told
 * whether a transition is running, so it names the new state's elements only then:
 * without one, nothing would take the names away again. `after`
 * runs once the animation ends, to take the names away again. A change that comes while
 * a transition runs cuts that transition short, and its `after` is left to the new one.
 */
export function withViewTransition(
  update: (animating: boolean) => Promise<void>,
  hooks: { before?: () => void; after?: () => void } = {},
): void {
  if (!canTransition()) {
    void update(false);
    return;
  }
  running?.skipTransition();
  hooks.before?.();
  const transition = document.startViewTransition(() => update(true));
  running = transition;
  ignoreSkip(transition);
  afterTransition(transition, () => {
    if (running !== transition) return;
    running = null;
    hooks.after?.();
  });
}

/**
 * A transition cut off before it animates rejects `ready`. Nothing here waits on it, so
 * without a handler the rejection would surface as an uncaught error.
 */
function ignoreSkip(transition: ViewTransition): void {
  transition.ready.catch(() => {});
}

/**
 * Run `done` once `transition` is over, however it ends. `finished` can reject: Chrome
 * rejects it when the next page does not take part in a page-to-page transition, and
 * `.finally()` would pass that rejection on, uncaught.
 */
function afterTransition(transition: ViewTransition, done: () => void): void {
  transition.finished.then(done, done);
}

/** True when any part of `el` is inside the window. */
export function inView(el: Element): boolean {
  const r = el.getBoundingClientRect();
  return r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth && r.height > 0;
}

// ---------------------------------------------------------------------------
// Between pages: a species' name moves between its card and the species heading.
// ---------------------------------------------------------------------------

/** The binomial on the /identify/ card that links to `url`, if one is on the page and in view. */
function cardNameFor(url: string): HTMLElement | null {
  const path = new URL(url).pathname;
  for (const card of document.querySelectorAll<HTMLAnchorElement>('a.pnwm-krg-card')) {
    if (new URL(card.href).pathname === path) {
      return inView(card) ? card.querySelector<HTMLElement>('.pnwm-krg-label em') : null;
    }
  }
  return null;
}

/** Give `el` the shared name until the transition ends. */
function nameUntilDone(el: HTMLElement, transition: ViewTransition): void {
  el.style.viewTransitionName = SPECIES_NAME;
  afterTransition(transition, () => { el.style.viewTransitionName = ''; });
}

/** Listen for page changes. Called once, from main.ts. */
export function initPageTransitions(): void {
  addEventListener('pageswap', onPageSwap);
  addEventListener('pagereveal', onPageReveal);
}

/**
 * Where a navigation is going, from a `pageswap` event's activation. The DOM types say its
 * entry is always there, but Chrome gives none for some navigations (a link to /identify/
 * with a query string, opened from /identify/), so this takes the looser shape it really has.
 */
export function destinationUrl(
  activation: { readonly entry: { readonly url: string | null } | null } | null | undefined,
): string | null {
  return activation?.entry?.url ?? null;
}

// Leaving a page. On /identify/, name the card the reader opened. On a species page
// scrolled past its heading, take the heading's name away, or the heading of the next
// page would fly in from above the window.
function onPageSwap(e: PageSwapEvent): void {
  if (!e.viewTransition) return;
  ignoreSkip(e.viewTransition);
  const to = destinationUrl(e.activation);
  const card = to ? cardNameFor(to) : null;
  if (card) nameUntilDone(card, e.viewTransition);
  const heading = document.querySelector<HTMLElement>('.species-title h1 em');
  if (heading && !inView(heading)) {
    heading.style.viewTransitionName = 'none';
    afterTransition(e.viewTransition, () => { heading.style.viewTransitionName = ''; });
  }
}

// Arriving back on /identify/ (from the back-forward cache, so the results are still
// drawn): name the card of the species the reader is coming back from.
// A browser without the Navigation API cannot say where the reader came from, so there
// the card is not named and the name simply fades.
function onPageReveal(e: PageRevealEvent): void {
  if (!e.viewTransition) return;
  ignoreSkip(e.viewTransition);
  const from = 'navigation' in window ? window.navigation.activation?.from?.url : undefined;
  const card = from ? cardNameFor(from) : null;
  if (card) nameUntilDone(card, e.viewTransition);
}
