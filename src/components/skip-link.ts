// The "Skip to main content" link (WCAG 2.4.1) moves keyboard focus into <main>.
//
// <main> is made focusable only for that moment. A <main tabindex="-1"> that stays in
// the page makes iOS Safari scroll back to the top of <main> when Back restores the page
// from memory, so a reader loses their place in a long list such as Identify's results
// (#480; WebKit bug 272624: https://bugs.webkit.org/show_bug.cgi?id=272624). Without
// JavaScript the link still moves the scroll position, as any in-page link does.

/**
 * Make `target` focusable, focus it, and make it unfocusable again once focus leaves it
 * or the page is left: a tap on a link need not move focus, and the page must not be
 * stored for Back with <main> still focusable.
 */
export function focusOnce(target: HTMLElement): void {
  const done = new AbortController();
  const unfocusable = (): void => { target.removeAttribute('tabindex'); done.abort(); };
  target.setAttribute('tabindex', '-1');
  target.addEventListener('blur', unfocusable, { signal: done.signal });
  addEventListener('pagehide', unfocusable, { signal: done.signal });
  target.focus();
}

/** Wire every skip link on the page to move focus to its target as well as scrolling to it. */
export function initSkipLinks(): void {
  for (const link of document.querySelectorAll<HTMLAnchorElement>('a.skip-link[href^="#"]')) {
    link.addEventListener('click', () => {
      const target = document.getElementById(decodeURIComponent(link.hash.slice(1)));
      if (target) focusOnce(target);
    });
  }
}
