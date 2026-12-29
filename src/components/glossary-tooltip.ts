/**
 * Glossary term tooltip -- shows definition + image on hover, focus or tap.
 *
 * Reads data-definition and data-image-url from <abbr class="glossary-term">
 * elements inserted by the build-time glossary transform.
 *
 * Removes the `title` attribute at runtime to prevent the browser's native
 * tooltip from appearing alongside the custom one. The definition is exposed via
 * aria-describedby on the popover, NOT aria-label on the term: aria-label would
 * REPLACE the term's accessible name, so a screen reader reading the sentence
 * would say a 250-word definition where the word "thorax" belongs.
 *
 * The popovers are popover="manual", so this file does all the opening and closing.
 * The browser dismisses a popover="auto" on any press outside it, and the term is
 * outside it: a mouse click on a hovered term closed the definition, and so did the
 * same tap that had opened it through the `mouseenter` sent after a touch (#491).
 */

import { popoverLeft } from './popover-position.ts';

const terms = document.querySelectorAll<HTMLElement>('abbr.glossary-term');

/** The one term whose definition is open, if any. */
let openTerm: { abbr: HTMLElement; popover: HTMLElement; hide: () => void } | undefined;

// A tap or click anywhere but the open term closes its definition. `pointerup` rather
// than `click`, which iOS Safari does not send to the document for a tap on plain
// text; a touch that scrolls the page ends in `pointercancel`, so it closes nothing.
// A press on the definition itself is left to its `click` listener: hidden already at
// `pointerup`, it would let the tap's click through to whatever lies underneath.
document.addEventListener('pointerup', (event) => {
  const target = event.target as Node;
  if (openTerm && !openTerm.abbr.contains(target) && !openTerm.popover.contains(target)) openTerm.hide();
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') openTerm?.hide();
});

terms.forEach((abbr: HTMLElement, index: number) => {
  let hideTimer: ReturnType<typeof setTimeout> | undefined;
  // Create per-term popover element
  const popover = document.createElement('div');
  popover.id = `gt-popover-${index}`;
  popover.className = 'glossary-popover';
  popover.setAttribute('popover', 'manual');
  popover.setAttribute('role', 'tooltip');
  // No aria-hidden toggling: the popover is the target of aria-describedby, and
  // marking it hidden while it is referenced is contradictory. Closed popovers are
  // already display:none, which keeps them out of the reading order on their own.
  popover.innerHTML = '<img class="gt-img" alt="" hidden><p class="gt-def"></p>';
  document.body.appendChild(popover);

  // Non-null assertions justified: elements are authored at build time via innerHTML above
  const gtImg = popover.querySelector<HTMLImageElement>('.gt-img')!;
  const gtDef = popover.querySelector<HTMLParagraphElement>('.gt-def')!;

  // Populate the definition up front rather than on first show(), so the
  // aria-describedby reference below resolves to real text from the outset.
  gtDef.textContent = abbr.dataset.definition ?? '';

  // Drop the native tooltip (it would duplicate the custom popover) and point at
  // the popover as the term's DESCRIPTION. The term keeps its own text as its
  // accessible name — see the note in the file header on why aria-label is wrong.
  abbr.removeAttribute('title');
  abbr.setAttribute('aria-describedby', popover.id);
  // Make keyboard-focusable (D-06)
  abbr.setAttribute('tabindex', '0');

  // A tap toggles the definition. The `mouseenter` and `focus` that follow a touch
  // open it before `click` arrives, so what the tap should do depends on whether it
  // was open when the finger went down. Undefined for a mouse, whose clicks do nothing.
  let openBeforeTap: boolean | undefined;
  abbr.addEventListener('pointerdown', (event) => {
    openBeforeTap = event.pointerType === 'mouse' ? undefined : popover.matches(':popover-open');
  });
  abbr.addEventListener('click', () => {
    if (openBeforeTap === undefined) return;
    clearTimeout(hideTimer);
    if (openBeforeTap) hide();
    else {
      show();
      // Opened by a tap, so it takes the taps made on it (see theme.css).
      popover.dataset.openedByTap = '';
    }
    openBeforeTap = undefined;
  });
  popover.addEventListener('click', () => hide());

  abbr.addEventListener('mouseenter', () => {
    clearTimeout(hideTimer);
    show();
  });
  abbr.addEventListener('mouseleave', () => {
    hideSoon();
  });
  abbr.addEventListener('focus', () => {
    clearTimeout(hideTimer);
    show();
  });
  abbr.addEventListener('blur', () => {
    hideSoon();
  });

  // Leaving a focused term sends both `mouseleave` and `blur`. The second must replace
  // the first's timer: a timer left running with no handle cannot be cancelled, and
  // closes a definition the reader has since reopened.
  function hideSoon(): void {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => hide(), 80);
  }

  function show(): void {
    const imageUrl = abbr.dataset.imageUrl;

    if (imageUrl) {
      gtImg.src = imageUrl;
      gtImg.hidden = false;
    } else {
      gtImg.src = '';
      gtImg.hidden = true;
    }

    if (openTerm && openTerm.abbr !== abbr) openTerm.hide();
    openTerm = { abbr, popover, hide };

    // Position off-screen before showing to prevent flash
    popover.style.left = '-9999px';
    popover.style.top = '-9999px';

    popover.showPopover();
    place();
  }

  /** Put the open popover below the term (D-04, D-05), inside the viewport's sides. */
  function place(): void {
    const rect = abbr.getBoundingClientRect();
    const left = popoverLeft(rect.left, popover.offsetWidth, document.documentElement.clientWidth);
    popover.style.left = left + window.scrollX + 'px';
    popover.style.top = rect.bottom + window.scrollY + 6 + 'px';
  }

  // The illustration can widen the popover when it arrives, so place it again.
  gtImg.addEventListener('load', () => {
    if (popover.matches(':popover-open')) place();
  });

  function hide(): void {
    if (openTerm?.abbr === abbr) openTerm = undefined;
    delete popover.dataset.openedByTap;
    try { popover.hidePopover(); } catch (_) { /* already hidden */ }
  }
});
