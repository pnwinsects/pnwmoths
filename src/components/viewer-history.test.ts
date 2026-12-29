import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { viewerPhoto, withViewerPhoto } from './viewer-history.ts';
import { savedScroll, withScroll } from './back-scroll.ts';

describe('viewerPhoto / withViewerPhoto', () => {
  it('reads back the photograph written for the same slideshow', () => {
    assert.equal(viewerPhoto(withViewerPhoto(null, 'cecrita-lunata', 3), 'cecrita-lunata'), 3);
  });

  it('keeps what the entry already holds, and replaces an earlier photograph', () => {
    const state = withViewerPhoto(withViewerPhoto({ other: 1 }, 'a-b', 1), 'a-b', 2);
    assert.equal(state['other'], 1);
    assert.equal(viewerPhoto(state, 'a-b'), 2);
  });

  it('shares an entry with the saved scroll position, whichever is written second', () => {
    const scrolledLast = withScroll(withViewerPhoto(null, 'a-b', 2), 400);
    const openedLast = withViewerPhoto(withScroll(null, 400), 'a-b', 2);
    for (const state of [scrolledLast, openedLast]) {
      assert.equal(savedScroll(state), 400);
      assert.equal(viewerPhoto(state, 'a-b'), 2);
    }
  });

  it('is null for an entry with no viewer open, or another slideshow\'s', () => {
    for (const state of [null, undefined, 'x', {}, { pnwmViewer: null }, { pnwmViewer: 2 }]) {
      assert.equal(viewerPhoto(state, 'a-b'), null);
    }
    assert.equal(viewerPhoto(withViewerPhoto(null, 'c-d', 0), 'a-b'), null);
  });

  it('is null for a photograph position that is not a whole number from zero up', () => {
    for (const photo of [-1, 1.5, Number.NaN]) {
      assert.equal(viewerPhoto(withViewerPhoto(null, 'a-b', photo), 'a-b'), null);
    }
  });
});
