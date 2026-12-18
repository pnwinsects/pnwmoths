# 0065. Identify keeps its ticked characters in the URL, each named by its question and state

**Status:** Accepted (2026-12-18)
Fixes [#482](https://github.com/pnwinsects/pnwmoths/issues/482)

## Context

Identify kept the characters a reader had ticked only in the page's memory. Two things
followed:

- **Back from a species page lost the ticks** whenever the browser had not kept Identify in
  memory and loaded it again instead. Browsers drop pages from memory under memory pressure,
  and Firefox did so every time in the view-transitions trial
  ([#481](https://github.com/pnwinsects/pnwmoths/pull/481)).
- **A selection could not be shared.** Someone working through a specimen could not send a
  colleague the characters they could see.

## Decision

**The ticks live in the page's query string, each named by its question and its state.**
Washington, June and July read:

`/identify/?in-which-state-province-was-the-moth-found=washington&in-which-month-was-the-moth-found=june,july`

[`key-url.ts`](../../src/_lib/key-url.ts) turns a question or a state into its name (lower
case, accents dropped, every run of other characters one hyphen) and goes between a selection
and a query string; [`pnwm-identify.ts`](../../src/components/pnwm-identify.ts) reads the URL
when the page loads and writes it on every change.

- **Each change replaces the URL rather than adding a history entry,** so Back still leaves
  Identify in one step. Clear all removes the query string.
- **Opening a link ticks its characters** and opens the categories and questions that hold them.
  Names are read loosely (capitals, spaces and escapes are forgiven), so a link typed by hand works.
  Until the key matrix arrives the results say they are being found, not that nothing matches,
  and if it never arrives they say the key could not be loaded.
- **A tick the page cannot apply is dropped, and the page says which,** rather than quietly
  showing a different selection: a name the key does not have, or a follow-up question without
  the answer that shows it. The notice shows at most five names, each cut short, and only as
  letters, digits and hyphens, so a link cannot put a sentence of its own on the page.
  Parameters other sites add to shared links (`utm_…`, `fbclid`, `gclid`) are ignored; others
  will show in the notice, which is harmless.
- **The page returns to how the reader left it** when it is loaded again from history: the
  window's scroll position, the filter panel's own (above 768px the panel scrolls separately),
  and which categories and questions were open, which the URL does not say. The browser cannot
  restore the positions itself, because the results are drawn only after the key matrix arrives;
  so the page keeps them in its history entry, both when it is left (`pagehide`) and when it is
  hidden (`visibilitychange`, which phones send when they may discard the tab and `pagehide`
  never comes). It scrolls back once the results are drawn, unless the reader has started
  moving about the page meanwhile.
- **`build-key.ts` fails the build** if two questions, or two states of one question, come out with
  the same name, because a link could not tell them apart. The key has none today.

`npm run smoke:browser` ticks a character, opens another category, scrolls the panel and the
window, opens a species, goes Back, and requires the same ticks, results, open sections and both
scroll positions; then opens a link naming a question the key lacks and requires the notice.
Playwright's browsers never keep a page in memory for Back, so the case where the browser restores
the page whole is checked by hand.

## Alternatives considered

- **Name each tick by the character's number, as the key matrix does.** Shorter links, but a
  character's number is its column position in `data/key-scores.csv`
  ([ADR 0048](0048-key-scores-one-row-per-species.md)): adding a character to the middle of the key
  renumbers every one after it, and an old link would then tick different characters without
  saying so. A version stamp of the key in the link would catch that, but every link would go
  stale with every change to the key. Peter chose names.
- **Add a history entry for each tick,** so Back would step through the selection. Rejected:
  Back would take as many presses to leave Identify as there were ticks.

## Consequences

- Links are long: 29 of the 55 questions have names over 60 characters, the longest 111.
- Rewording a question or a state in `data/key-scores.csv` breaks links that name it. The page then
  says what it could not tick, and the rest of the link still works.
