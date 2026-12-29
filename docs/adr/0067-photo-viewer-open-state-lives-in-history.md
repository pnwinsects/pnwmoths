# 0067. The photo viewer is open exactly when the current history entry says so

**Status:** Accepted (2026-12-28)
Fixes [#495](https://github.com/pnwinsects/pnwmoths/issues/495)

## Context

The full-size photo viewer on a species page covers the screen. On Android, Back is how people
close anything that does. Opening the viewer only set a flag in the component, so Back had
nothing to close and left the species page: a reader who had opened a photograph and zoomed in
landed on the page they came from, and had to find the species again.

## Decision

**The viewer is open exactly when the current history entry says so.** The entry says so with
one key in its state, naming the slideshow (by species slug) and the position of the photograph
showing. The URL does not change.

- **Opening adds an entry.** It copies the state already there, such as the scroll position that
  [`back-scroll.ts`](../../src/components/back-scroll.ts) keeps, and adds the key.
- **One method makes the viewer match the entry,** and runs on `popstate`, when the page is
  restored from the back-forward cache, and when the page is first drawn. So Back closes the
  viewer and Forward opens it again.
- **The close button, Escape and a press on the backdrop go back one entry,** and leave the
  closing to `popstate`. They go back only once, however many times they are used before the
  browser gets there.
- **Stepping to another photograph replaces the entry's state,** so one Back closes the viewer
  however many photographs the reader looked at. The write waits until the reader has stopped
  stepping for 300 ms, and each step restarts the wait. It is made at once before the close
  button or Escape goes back, and when the reader leaves the page (`pagehide`). It is dropped if the current entry is no longer the viewer's.
- **A page loaded again on an entry that has the viewer open** (a reload, or a tab the browser
  had discarded) opens it at that photograph. The entry below is still there, so Back and the
  close button behave as before.

The reading and writing of the key is in
[`viewer-history.ts`](../../src/components/viewer-history.ts).
`npm run smoke:browser` opens the viewer, steps through photographs, goes Back and Forward,
reloads, leaves the page straight after a step and comes back, closes the viewer with the button and with Escape pressed twice, and requires that one Back
then leaves the species page.

## Alternatives considered

- **Keep the flag in the component and close it on `popstate`.** The flag and the history can
  then disagree, after Forward or a reload for example, and each such case needs its own repair.
- **Close the viewer and drop the key when a page is loaded again on such an entry.** Dropping
  the key leaves two entries for the species page that look alike, so the next Back would seem
  to do nothing. Going back from script as the page loads moves the reader without a press.
- **A native `<dialog>` or `CloseWatcher`,** which Chrome on Android closes on Back without a
  history entry. Safari and Firefox would still leave the page, and Forward could not reopen it.
- **Name the open photograph in the URL** (a fragment or a query string). That would make a link
  to a photograph, which nobody has asked for, and a position in a slideshow is not a stable
  name for one: it moves when photographs are added.
- **Add an entry for each photograph.** Ten photographs would cost ten Back presses.

## Consequences

- After the viewer is closed, the browser's Forward opens it again.
- A species page has one slideshow today. The slug in the key keeps two apart if a page ever
  shows the slideshows of two species.
- WebKit refuses history writes past about 100 in a short time, throwing a `SecurityError`, and
  counts `pushState` and `replaceState` together. Waiting before the write keeps a held arrow key
  from reaching that. If a write is refused anyway, the viewer carries on: a refused
  `replaceState` leaves the entry with an earlier photograph, and a refused `pushState` opens the
  viewer without an entry, so that the close button and Escape close it but Back leaves the page.
- A reader who presses the browser's Back within 300 ms of a step loses that step from the
  entry, because the entry has already changed when the page hears of it: Forward reopens the
  photograph recorded before.
- A reload within 300 ms of a step reopens the photograph recorded before. Chromium ignores a
  history write made in `pagehide` during a reload, though it keeps one made on leaving the
  page. A reload that soon after a step takes a deliberate effort, and costs one step.
