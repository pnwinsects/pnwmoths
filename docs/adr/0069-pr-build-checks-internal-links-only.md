# 0069. The pull request build checks internal links only

**Status:** Accepted

Supersedes in part [0027](0027-no-link-check-cache.md) and
[0028](0028-link-rot-reporting.md): both describe the pull request check as covering outside links.

## Context

`npm run build`, which the pull request build runs, ended with a link check that fetched every
outside address the site links to (apart from those [`lychee.toml`](../../lychee.toml) excludes).
A contributor's pull request therefore failed whenever one of those hosts did not answer GitHub's
runners, although the contributor had not caused the failure and could not fix it.
[ADR 0027](0027-no-link-check-cache.md) named this as the trade to watch.

On 28 and 29 December 2026 six pull request builds failed this way, on three hosts
(`agr.mt.gov`, `artsci.usu.edu` and `museum.entomology.wsu.edu`), and none of the failures was
caused by the change under test
([#263](https://github.com/pnwinsects/pnwmoths/issues/263) has the runs). Each passed on a re-run
or after the host recovered, and all three hosts answered a workstation within a second at the
time. One of the failing addresses, the Utah State University insect collection page, had been
added that day to correct an outdated one and was right.

When #263 was filed, there was nowhere else for a broken outside link to be noticed.
[ADR 0028](0028-link-rot-reporting.md) has since added a weekly run that checks the same links
and reports to a GitHub issue after two consecutive failures.

## Decision

**`npm run build` checks internal links only**, by running lychee with `--offline`. Internal links
are the ones a change to this repository can break, and the only ones every contributor can fix.

**Outside links are checked by the weekly [`link-rot.yml`](../../.github/workflows/link-rot.yml)
run alone.** It runs `npm run links:check-json`, which does not pass `--offline`, and is otherwise
unchanged. `offline` is set on the command line in `package.json`, not in `lychee.toml`, because
both checks read that file.

**The advisory link check in `production.yml` and `staging.yml` is removed.** It ran with
`continue-on-error`, so ADR 0028 found that it reported to nobody. Offline, it would repeat the
pull request build's check on the same source. Production can differ from that build only by its
analytics data and by changes merged since the pull request was last built, and a step nobody reads
would not report a broken link from either. Staging's `/pnwmoths/` prefix is stripped by the
`remap` in `lychee.toml` before links are resolved, so it would find nothing more there. With the
step gone, neither workflow installs lychee.

The pull request build no longer passes `GITHUB_TOKEN` to `npm run build`. The token was there so
that lychee could check `github.com` links, and the offline check contacts no host. The weekly run
keeps it.

## What the offline check catches

It fails on a link, in an emitted page, to a page or file that is not in `_site/`: an `<a href>` to
a missing page or download, and a missing stylesheet or preloaded module.

It does not catch the following. None of these is new: the check before this decision missed them
too.

- **A broken fragment.** `/about/#no-such-heading` passes if `/about/` exists, because fragment
  checking (`--include-fragments`) is not turned on.
- **A link to a directory that has no `index.html`.** The directory existing is enough.
- **A missing image**, local or on the CDN, when its address ends in an image extension, because
  `lychee.toml` excludes those. [ADR 0017](0017-reproducible-committed-artifacts.md) and
  [ADR 0022](0022-pregenerated-image-derivatives.md) describe how CDN images are proven instead.
- **A missing `<script src>`.** lychee skips the contents and attributes of `script` elements
  unless `--include-verbatim` is passed. The browser smoke test
  ([ADR 0035](0035-browser-smoke-gate.md)) covers the scripts of the pages it drives.
- **An absolute link to the site's own domain**, such as `https://moths.pnwinsects.org/about/`,
  which is an outside address to lychee. Addresses of pages there are excluded in both checks.

## Consequences

- An outage or a refusal by an outside host no longer fails a pull request.
- **A mistyped outside address no longer fails the pull request that adds it.** It is found after
  merge by the weekly run, and listed as broken in the tracking issue after the second consecutive
  failure, which can be two weeks later. Until then a visitor can follow a broken link. This is
  the price of the decision, and whoever adds an outside link should open it first.
- A contributor can run `npm run build` without outside hosts being reachable for the link check.
- The `exclude` entries in `lychee.toml` for outside hosts now matter to the weekly run only. A
  host that refuses GitHub's runners produces a false entry in the tracking issue rather than a
  red pull request.
- The weekly run is now the only thing that looks at outside links. If that workflow stops working,
  nothing else will notice link rot (ADR 0028 records the same risk).

## Alternatives considered

- **Check, in the pull request, only the outside addresses the pull request adds**, as the build
  is meant to do for new CDN image addresses (that step currently skips every address:
  [#506](https://github.com/pnwinsects/pnwmoths/issues/506)). Rejected: the correct Utah State University address added in
  [#504](https://github.com/pnwinsects/pnwmoths/pull/504) timed out from GitHub's runners in two
  pull request builds the same day, so this rule would have failed the very pull request that fixed
  the link.
- **Exclude each host as it fails.** Rejected: an excluded host is never checked again by anything,
  including the weekly run, and the three hosts above do answer most of the time.
- **Accept timeouts and server errors in the pull request check.** Rejected: it would still fetch
  outside addresses on every build, and a host that refuses a runner outright answers in other
  ways too.
- **Keep the advisory check in production, offline or not.** Rejected: with outside links it
  reports to nobody, and offline it repeats a check that has already passed.
