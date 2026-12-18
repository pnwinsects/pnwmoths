// iOS Safari loses the scroll position when Back brings a page out of its back-forward
// cache: the page reappears whole, with everything it held, but at the top (#480; WebKit
// bug 273617: https://bugs.webkit.org/show_bug.cgi?id=273617). A log on an iPhone showed
// the position was already 0 when `pageshow` fired, with no scroll, resize or focus change
// before it, and that scrolling back once stuck. So each page keeps its own scroll position
// in its history entry as it is left, and scrolls back to it when it is shown again from
// that cache, unless the reader has touched it first. Every other browser has kept the
// position already, so for them this does nothing.
//
// A page that is loaded again rather than restored runs its scripts afresh and is not
// helped here; Identify restores its own position then (ADR 0065).

const KEY = 'pnwmScrollY';
/** Closer than this, the page is where it was. */
const TOLERANCE = 2;
/** Check again this long after the page is shown, in case Safari moves it after the event. */
const RECHECK_MS = [100, 500];

/** The scroll position a history entry's state holds under this module's key, if any. */
export function savedScroll(state: unknown): number | null {
  if (!state || typeof state !== 'object' || !(KEY in state)) return null;
  const y: unknown = Reflect.get(state, KEY);
  return typeof y === 'number' && Number.isFinite(y) && y >= 0 ? y : null;
}

/** The state to save as the page is left: whatever is there already, plus the position. */
export function withScroll(state: unknown, y: number): Record<string, unknown> {
  return { ...(state && typeof state === 'object' ? state : {}), [KEY]: y };
}

/** Where to scroll back to, or null if the page is already there or nothing was saved. */
export function scrollBackTo(saved: number | null, current: number): number | null {
  return saved !== null && Math.abs(current - saved) > TOLERANCE ? saved : null;
}

export function initBackScroll(): void {
  addEventListener('pagehide', () => {
    history.replaceState(withScroll(history.state, scrollY), '');
  });
  addEventListener('pageshow', (e) => {
    if (!e.persisted) return;
    const saved = savedScroll(history.state);
    if (saved === null) return;
    const listeners = new AbortController();
    let moved = false;
    // Stop once the reader acts (a click covers a screen reader's activation, which sends
    // none of the others), goes to another history entry of this page, or leaves it: a
    // later look would then scroll to a position saved for somewhere else.
    for (const type of ['wheel', 'touchstart', 'keydown', 'pointerdown', 'click', 'popstate', 'hashchange', 'pagehide']) {
      addEventListener(type, () => { moved = true; }, { once: true, passive: true, signal: listeners.signal });
    }
    const check = (): void => {
      if (moved) return;
      const y = scrollBackTo(saved, scrollY);
      if (y !== null) scrollTo(0, y);
    };
    check();
    for (const ms of RECHECK_MS) setTimeout(check, ms);
    setTimeout(() => listeners.abort(), Math.max(...RECHECK_MS) + 1);
  });
}
