# 0068. On a touch screen, one finger scrolls the page and two move the map or plate

**Status:** Accepted
**Date:** 2026-12-28
**Issues:** [#489](https://github.com/pnwinsects/pnwmoths/issues/489),
[#490](https://github.com/pnwinsects/pnwmoths/issues/490)

## Context

On a phone 360 CSS pixels wide, the occurrence map on a species page is 312 by 320 pixels and the
plate viewer on a plate page is 312 by 494. Both took every touch that started on them
(`touch-action: none`), so a swipe meant to scroll the page moved the map or plate instead. A reader
could not get past them without finding the narrow margin beside them, and three swipes left the map
over open ocean with only zoom buttons to find the records again.

## Decision

- **One finger scrolls the page. Two fingers move and zoom the map or plate.** The rule is the same
  on both, so a reader learns it once.
- **A one-finger drag shows a hint** over the surface ("Use two fingers to move the map", or "the
  plate"), which fades after a moment. A tap shows none. The hint is hidden from screen readers, so
  it is not announced on every swipe, and it does not fade under reduced motion: it appears and
  disappears at once.
- **A mouse or trackpad behaves as before:** drag pans, and the wheel zooms. The choice is made by
  the input in use, never by what the device could do, so a laptop with a touch screen gets both.
- **The map has a "Return to all records" button** under its zoom buttons. It is shown whenever any
  record is plotted, not only after the map has moved: a button that stays put is easier to find, and
  pressing it when nothing has moved does no harm.
- **In the plate viewer's full-page view one finger still pans**, because there is no page to scroll.

The hint and the detection of a one-finger drag are shared
([`two-finger-hint.ts`](../../src/components/two-finger-hint.ts)). Letting the page scroll is not,
because the two libraries differ:

- Leaflet has one drag handler for mouse and touch. The map switches it off when a finger or stylus
  is the pointer and on again for a mouse, and sets `touch-action: pan-x pan-y`.
- OpenSeadragon has a `cooperativeGestures` option that does this for touch, including stopping
  iOS Safari from scrolling during a two-finger gesture. It also makes the wheel zoom only with Ctrl
  or ⌘ held, so the viewer component takes the wheel back, and it replaces the built-in hint with
  ours.

## Alternatives rejected

- **Tap to activate:** the map takes one-finger drags only after a tap, and gives them back on a tap
  outside. It keeps one-finger panning, but adds a mode that has to be shown and explained, and a tap
  on the map already means something (it opens a record's popup).
- **A button to return to the records, and nothing else.** It recovers from the lost map but leaves
  the page hard to scroll.
- **Turning Leaflet's dragging off on touch devices.** Choosing by device takes the mouse drag away
  from a laptop with a touch screen.

## Consequences

- Moving the map or plate on a phone now takes two fingers. The hint teaches this at the moment a
  reader tries one.
- Pinching on the map or plate zooms it and not the page.
- A stylus that sends touch events is treated as a finger, so on those screens it scrolls the page
  and no longer drags the map.
- The plate viewer copies OpenSeadragon's wheel zoom, a few lines that could drift from the library's
  on an upgrade. The browser smoke checks fail if the wheel stops zooming or starts scrolling.
- The full-screen photograph viewer on a species page is unchanged and keeps one-finger panning.
- The browser smoke checks cover this in headless Chromium at phone size. iOS Safari is not covered.
