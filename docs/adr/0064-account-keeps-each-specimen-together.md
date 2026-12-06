# 0064. A tiled species account keeps each specimen's photographs together, dorsal first

**Status:** Accepted (2026-12-03)
Refines [0041](0041-account-shows-photos-tiles-do-not-cover.md) · Fixes [#475](https://github.com/pnwinsects/pnwmoths/issues/475)

## Context

[ADR 0041](0041-account-shows-photos-tiles-do-not-cover.md) has a tiled species account
show every tile, and then every catalogued photograph that no tile covers, in `weight`
order. That order works when a specimen is tiled on both sides or on neither. It fails
when a specimen is tiled on one side only, because that side is then shown before the
other, whichever it is.

*Xestia c-nigrum* has one tile: specimen A's ventral side. Its account opened on that
ventral view, with specimen A's dorsal photograph second. The curator reported the two
as "reversed" ([#475](https://github.com/pnwinsects/pnwmoths/issues/475)). Each figure
was labelled correctly; only the order was wrong. Of the 1,279 tiled species, it was the
only one whose account opened on a ventral view.

## Decision

**The account starts from ADR 0041's order, then gathers each specimen's photographs where
that specimen first appears, dorsal before ventral, then any other view.** Tiles come
first in the tile manifest's order, so a tiled specimen still comes before an untiled one.
A photograph with no specimen letter keeps its place.

`pickAccountPhotos` returns this order as `slides`, a list of tiles and photographs that
the template renders in one loop. Every mode has `slides`, so the template no longer
decides the order.

The change reorders only *Xestia c-nigrum*: A dorsal, A ventral (the tile), B dorsal,
B ventral.

## Alternatives considered

- **Order tiles and photographs together by `weight`, giving each tile the weight of the
  row it covers.** Rejected: the weights on tiled species were never set to match the
  tiles. Ordering by them would reorder 46 accounts, and some, such as *Sympistis
  ragani*, would then open on a ventral view.
- **Order by specimen letter, dorsal before ventral, whether tiled or not.** This would
  also reorder 13 accounts where an untiled specimen A now follows tiled specimens B
  and C (*Macaria lorquinaria*, *Speranza bitactata*, and others), and would move
  specimens with catalogue numbers (`OSAC_…`, `WWUC…`) after the lettered ones. That
  is the curator's choice about the order of specimens, not a fix for this report, so it
  is left for him to ask for.

## Consequences

- An account can now alternate between deep-zoom and plain figures. The slideshow
  already chooses the viewer per figure from `data-tiles-path` (ADR 0041), so nothing
  else changes.
- The share image still uses the first tile in the manifest, so *Xestia c-nigrum*'s
  share image is still its ventral side. ADR 0041 left the share rule alone, and this
  decision does too.
