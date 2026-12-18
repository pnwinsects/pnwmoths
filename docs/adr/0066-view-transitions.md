# 0066. Changes on Identify and Browse, and moves between pages, are shown as view transitions

**Status:** Accepted (2026-12-18)

## Context

On `/identify/`, ticking a character replaces the results at once: hundreds of cards appear,
vanish or change places in one frame, and the reader cannot see which species dropped out.
On `/browse/`, opening a family pushes every row below it down in one jump. Moving between
pages blanks the screen and redraws it.

The browser's View Transitions API takes a picture of the page before a change and after
it, and animates between the two. Two of Peter's other sites adopted it in December 2026,
and their findings shaped this one:

- **Beeline** moved its listing pages and its batch of determinations to view transitions,
  kept each one short, put it all under `prefers-reduced-motion: no-preference`, and named
  only the rows on screen.
- **SalishSea.io** found that a name given inside a component's shadow root is ignored by
  Firefox and Safari, and that Safari 27.2 left its cards broken after transitions within a
  page, only on a real screen. Its cards also sit in a scroll box, so their pictures drew
  over the header. It moved that animation off view transitions (its decision 140, in the
  salish-sea/salishsea-io repo) and kept them for moving between pages.

Neither of SalishSea's problems applies here. `pnwm-identify`, `key-results-grid` and
`pnwm-taxon-browser` draw into the page itself, not into a shadow root, and neither the
results nor the tree scrolls inside a box of its own. Peter tried a trial build in desktop
Safari and iOS Safari, as well as Chromium, on 2026-12-18, and nothing was left broken.

## Decision

**Three changes are animated with view transitions, and nothing moves under reduced motion
or in a browser without the API.**

1. **Identify:** a change of selection, or Clear all, slides the result cards that stay to
   their new places, shrinks away the cards that leave and grows in the cards that arrive.
2. **Browse:** opening or closing a family, subfamily, tribe or genus slides the rows below
   it as whole rows, and the opened row's children grow in, or shrink away on closing.
3. **Between pages:** the old page fades into the new one in 150 ms, and a species' name
   moves from its card on `/identify/` into the species page's heading, and back on Back.

The rules are in [`theme.css`](../../src/styles/theme.css) (View transitions) and the script
in [`view-transitions.ts`](../../src/components/view-transitions.ts). The rules behind them:

- **Only what is on screen is named.** A selection can match over a thousand species, and
  the browser takes a picture of every named element. A card or row named before a change
  keeps its name after it, so one pushed off screen slides out rather than vanishing.
- **Names are set by script on the page itself, and taken away when the animation ends,**
  because each must be unique on the page and a leftover would make the next transition skip.
- **Only the pressed row's heading is named on Browse,** not the row: the row changes shape,
  and the browser would stretch its old picture into the new one. Its old picture is dropped
  at once, because its triangle turns while it moves, and two triangles cross-fading look like
  a star.
- **Presses reach the page during a transition** (`::view-transition { pointer-events: none }`),
  so a quick second tick is kept. A new change cuts the running transition short.
- **Lit draws after a delay,** so the change given to the browser waits for the components'
  `updateComplete` before the browser takes its picture of the new state.

`npm run smoke:browser` checks that the Identify and Browse changes start a transition, leave
no names behind, and start none under reduced motion.

## Alternatives considered

- **Animating heights with the Web Animations API, as SalishSea did.** Rejected for now:
  SalishSea needed it because of Safari's fault and its scroll box, neither of which showed up
  here, and a view transition animates cards that change places across a grid, which
  height animations cannot.
- **Naming the site header so it holds still between pages,** as Beeline did. Not needed: the
  header is the same picture on both pages, so a cross-fade leaves it still, and a named header
  would slide down from above when the old page was scrolled.
- **Moving the species photograph into the species page's slideshow,** as well as its name.
  Not possible across browsers: the slideshow draws in a shadow root.

## Consequences

- **iOS Safari tints the area behind the camera island from the transition's layer,** so
  that area flickers briefly when a transition runs. It is cosmetic, Safari's own, and cannot
  be reached from the page.
- **Chrome sometimes cancels a fade between pages,** depending on timing, and then throws an
  error the page cannot catch. The reader loses only the fade. The smoke check excuses that one
  message (`isCancelledPageFade` in [`check-browser-smoke.ts`](../../scripts/check-browser-smoke.ts)).
- **Firefox does not keep Identify in memory for Back once the fade between pages is on,** so
  Back loads it again. Before [ADR 0065](0065-identify-selection-in-the-url.md) that lost every
  tick; now the ticks come back from the URL and the page returns to where the reader was.
  Browse and the species pages were not affected, since they kept their state either way.
- **A thumbnail may still be loading** when a newly matched card grows in, and then appears a
  moment later.
- **Swiping back to Identify on iOS Safari jumps to the top of the results.** This is older
  than view transitions (production has it without them) and is tracked in
  [#480](https://github.com/pnwinsects/pnwmoths/issues/480).
