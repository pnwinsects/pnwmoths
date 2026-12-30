import { afterEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { PnwmImageSlideshow, RECORD_DELAY_MS } from './pnwm-image-slideshow.ts';
import { withViewerPhoto } from './viewer-history.ts';

describe('lightbox layout', () => {
  it('stacks the image and credit vertically while centering them', () => {
    const styles = PnwmImageSlideshow.styles.cssText;

    assert.match(
      styles,
      /\.lightbox\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*align-items:\s*center;[^}]*justify-content:\s*center;/s,
    );
  });
});

describe('_formatCaption', () => {
  it('returns location line with locality, state, and elevation', () => {
    const img = { locality: 'Snoqualmie Pass', state: 'WA', elevation: '3000' };
    const result = PnwmImageSlideshow.prototype._formatCaption.call({}, img);
    assert.deepEqual(result, ['Snoqualmie Pass, WA, 3000 ft.']);
  });

  it('returns a date line when year, month, and day are provided', () => {
    const img = { locality: 'Mt. Rainier', state: 'WA', elevation: '5000', year: '2020', month: '3', day: '15' };
    const result = PnwmImageSlideshow.prototype._formatCaption.call({}, img);
    assert.equal(result.length, 2);
    assert.equal(result[1], 'March 15 2020');
  });

  it('returns only year when no month or day provided', () => {
    const img = { locality: 'Olympic NP', state: 'WA', elevation: '1200', year: '2020' };
    const result = PnwmImageSlideshow.prototype._formatCaption.call({}, img);
    assert.equal(result.length, 2);
    assert.equal(result[1], '2020');
  });

  it('returns collector and photographer lines in correct order', () => {
    const img = {
      locality: 'Capitol Forest', state: 'WA', elevation: '800',
      year: '2021', month: '7', day: '4',
      collector: 'J. Doe', photographer: 'K. Roe',
    };
    const result = PnwmImageSlideshow.prototype._formatCaption.call({}, img);
    assert.equal(result.length, 4);
    assert.equal(result[0], 'Capitol Forest, WA, 800 ft.');
    assert.equal(result[1], 'July 4 2021');
    assert.equal(result[2], 'Coll. J. Doe');
    assert.equal(result[3], 'Photo © K. Roe');
  });

  it('returns empty array for empty img object', () => {
    const result = PnwmImageSlideshow.prototype._formatCaption.call({}, {});
    assert.deepEqual(result, []);
  });
});

describe('_buildDziUrl', () => {
  it('constructs DZI URL from cdnBaseUrl + tiles path + .dzi extension', () => {
    const ctx = { cdnBaseUrl: 'https://moths.pnwinsects.org' };
    const result = PnwmImageSlideshow.prototype._buildDziUrl.call(ctx, 'species-tiles/abagrotis-apposita/A-D');
    assert.equal(result, 'https://moths.pnwinsects.org/species-tiles/abagrotis-apposita/A-D.dzi');
  });

  it('handles institutional accession specimen ids', () => {
    const ctx = { cdnBaseUrl: 'https://moths.pnwinsects.org' };
    const result = PnwmImageSlideshow.prototype._buildDziUrl.call(ctx, 'species-tiles/feltia-herilis/WWUC0000003275-V');
    assert.equal(result, 'https://moths.pnwinsects.org/species-tiles/feltia-herilis/WWUC0000003275-V.dzi');
  });
});

// A strip mixes tiled specimens with catalogued photographs no tile covers (ADR 0041),
// so stepping through the lightbox walks EVERY slide and the viewer follows the slide.
function slide(overrides: Partial<{ tilesPath: string; src: string }> = {}) {
  return { src: 'x.jpg', thumb: 'x.jpg', alt: '', tilesPath: '', specimen: '', view: '', photographer: '', license: '',
    locality: '', state: '', elevation: '', year: '', month: '', day: '', collector: '', subspecies: '', ...overrides };
}

describe('_nextImage / _prevImage', () => {
  const tiled = slide({ tilesPath: 'species-tiles/abagrotis-apposita/A-D' });
  const plain = slide({ src: 'plain.jpg' });

  it('advances through every slide, tiled or not, and re-syncs the viewer', () => {
    let synced = 0;
    const ctx = { _images: [tiled, plain], _currentIndex: 0, _syncViewer: async () => { synced++; }, _recordPhoto: () => {} };
    PnwmImageSlideshow.prototype._nextImage.call(ctx);
    assert.equal(ctx._currentIndex, 1);
    assert.equal(synced, 1);
  });

  it('wraps from the last slide back to the first', () => {
    const ctx = { _images: [tiled, plain], _currentIndex: 1, _syncViewer: async () => {}, _recordPhoto: () => {} };
    PnwmImageSlideshow.prototype._nextImage.call(ctx);
    assert.equal(ctx._currentIndex, 0);
  });

  it('wraps from the first slide back to the last', () => {
    const ctx = { _images: [tiled, plain], _currentIndex: 0, _syncViewer: async () => {}, _recordPhoto: () => {} };
    PnwmImageSlideshow.prototype._prevImage.call(ctx);
    assert.equal(ctx._currentIndex, 1);
  });

  it('does nothing with no slides', () => {
    const ctx = { _images: [], _currentIndex: 0, _syncViewer: async () => { throw new Error('should not sync'); } };
    assert.doesNotThrow(() => PnwmImageSlideshow.prototype._nextImage.call(ctx));
    assert.equal(ctx._currentIndex, 0);
  });
});

describe('_usesOsd', () => {
  const tiled = slide({ tilesPath: 'species-tiles/abagrotis-apposita/A-D' });
  const plain = slide();
  const usesOsd = (ctx: object) => PnwmImageSlideshow.prototype._usesOsd.call({
    _currentImage: PnwmImageSlideshow.prototype._currentImage, _failedTiles: new Set(), ...ctx,
  });

  it('is false when the page has no high-res tiles at all', () => {
    assert.equal(usesOsd({ highResAvailable: false, _images: [tiled], _currentIndex: 0 }), false);
  });

  it('is true on a tiled slide and false on a plain photograph in the same strip', () => {
    assert.equal(usesOsd({ highResAvailable: true, _images: [tiled, plain], _currentIndex: 0 }), true);
    assert.equal(usesOsd({ highResAvailable: true, _images: [tiled, plain], _currentIndex: 1 }), false);
  });

  it('is false before any figure has been read', () => {
    assert.equal(usesOsd({ highResAvailable: true, _images: [], _currentIndex: 0 }), false);
  });
});

describe('_syncViewer', () => {
  it('tears the viewer down when stepping onto a plain photograph', async () => {
    let destroyed = false;
    const ctx = {
      _lightboxOpen: true, highResAvailable: true, _failedTiles: new Set<string>(), _currentIndex: 1, _syncGeneration: 0,
      _images: [slide({ tilesPath: 'species-tiles/x/A-D' }), slide()],
      _osdViewer: { destroy: () => { destroyed = true; } },
      _destroyViewer: PnwmImageSlideshow.prototype._destroyViewer,
      _currentImage: PnwmImageSlideshow.prototype._currentImage,
      _usesOsd: PnwmImageSlideshow.prototype._usesOsd,
      updateComplete: Promise.resolve(true),
    };
    await PnwmImageSlideshow.prototype._syncViewer.call(ctx);
    assert.equal(destroyed, true);
    assert.equal(ctx._osdViewer, null);
  });

  it('re-points an existing viewer when stepping onto another tile set', async () => {
    let opened = '';
    const ctx = {
      _lightboxOpen: true, highResAvailable: true, _failedTiles: new Set<string>(), _currentIndex: 1, _syncGeneration: 0, cdnBaseUrl: 'https://cdn',
      _images: [slide({ tilesPath: 'species-tiles/x/A-D' }), slide({ tilesPath: 'species-tiles/x/A-V' })],
      _osdViewer: { isOpen: () => true, open: (url: string) => { opened = url; } },
      _currentImage: PnwmImageSlideshow.prototype._currentImage,
      _destroyViewer: PnwmImageSlideshow.prototype._destroyViewer,
      _usesOsd: PnwmImageSlideshow.prototype._usesOsd,
      _buildDziUrl: PnwmImageSlideshow.prototype._buildDziUrl,
      shadowRoot: { querySelector: () => ({ contains: () => false }) },
      updateComplete: Promise.resolve(true),
    };
    await PnwmImageSlideshow.prototype._syncViewer.call(ctx);
    assert.equal(opened, 'https://cdn/species-tiles/x/A-V.dzi');
  });

  // OpenSeadragon can report the old request's failure on a viewer given a new tile set,
  // so a viewer that has not opened yet is destroyed rather than given one.
  it('destroys a viewer that is still opening rather than re-pointing it', async () => {
    // Building the replacement needs a browser, so the stub stops the sync at destroy().
    const stopped = new Error('destroyed');
    const ctx = {
      _lightboxOpen: true, highResAvailable: true, _failedTiles: new Set<string>(), _currentIndex: 1, _syncGeneration: 0,
      _images: [slide({ tilesPath: 'species-tiles/x/A-D' }), slide({ tilesPath: 'species-tiles/x/A-V' })],
      _osdViewer: {
        isOpen: () => false,
        open: () => { throw new Error('should not re-point'); },
        destroy: () => { throw stopped; },
      },
      _currentImage: PnwmImageSlideshow.prototype._currentImage,
      _destroyViewer: PnwmImageSlideshow.prototype._destroyViewer,
      _usesOsd: PnwmImageSlideshow.prototype._usesOsd,
      shadowRoot: { querySelector: () => ({ contains: () => false }) },
      updateComplete: Promise.resolve(true),
    };
    await assert.rejects(() => PnwmImageSlideshow.prototype._syncViewer.call(ctx), stopped);
  });

  it('does nothing while the lightbox is closed', async () => {
    const ctx = { _lightboxOpen: false, _syncGeneration: 0, _osdViewer: { destroy: () => { throw new Error('should not destroy'); } } };
    await assert.doesNotReject(() => PnwmImageSlideshow.prototype._syncViewer.call(ctx));
  });

  // The render await is where a keypress can land. A sync that started for the tiled
  // slide must not re-point the viewer once the user has moved on to a plain one.
  it('abandons a sync overtaken by a step onto a plain slide before render completed', async () => {
    let opened = 0;
    let release!: () => void;
    const rendered = new Promise<boolean>((resolve) => { release = () => resolve(true); });
    const ctx = {
      _lightboxOpen: true, highResAvailable: true, _failedTiles: new Set<string>(), _currentIndex: 0, _syncGeneration: 0, cdnBaseUrl: 'https://cdn',
      _images: [slide({ tilesPath: 'species-tiles/x/A-D' }), slide()],
      _osdViewer: { isOpen: () => true, open: () => { opened++; }, destroy: () => {} },
      _currentImage: PnwmImageSlideshow.prototype._currentImage,
      _destroyViewer: PnwmImageSlideshow.prototype._destroyViewer,
      _usesOsd: PnwmImageSlideshow.prototype._usesOsd,
      _buildDziUrl: PnwmImageSlideshow.prototype._buildDziUrl,
      shadowRoot: { querySelector: () => ({ contains: () => false }) },
      updateComplete: rendered,
    };
    const first = PnwmImageSlideshow.prototype._syncViewer.call(ctx);
    // The user steps onto the plain slide while the first sync is still waiting on render.
    ctx._currentIndex = 1;
    const second = PnwmImageSlideshow.prototype._syncViewer.call(ctx);
    release();
    await Promise.all([first, second]);
    assert.equal(opened, 0, 'the overtaken sync must not re-point the viewer');
    assert.equal(ctx._osdViewer, null, 'the latest sync tore the viewer down for the plain slide');
  });

  it('abandons a sync when the lightbox closes before render completed', async () => {
    let opened = 0;
    let release!: () => void;
    const rendered = new Promise<boolean>((resolve) => { release = () => resolve(true); });
    const ctx = {
      _lightboxOpen: true, highResAvailable: true, _failedTiles: new Set<string>(), _currentIndex: 0, _syncGeneration: 0, cdnBaseUrl: 'https://cdn',
      _images: [slide({ tilesPath: 'species-tiles/x/A-D' })],
      _osdViewer: { isOpen: () => true, open: () => { opened++; }, destroy: () => {} },
      _currentImage: PnwmImageSlideshow.prototype._currentImage,
      _destroyViewer: PnwmImageSlideshow.prototype._destroyViewer,
      _usesOsd: PnwmImageSlideshow.prototype._usesOsd,
      _buildDziUrl: PnwmImageSlideshow.prototype._buildDziUrl,
      shadowRoot: { querySelector: () => ({ contains: () => false }) },
      updateComplete: rendered,
    };
    const pending = PnwmImageSlideshow.prototype._syncViewer.call(ctx);
    ctx._lightboxOpen = false;
    release();
    await pending;
    assert.equal(opened, 0);
  });
});

describe('_tilesFailed', () => {
  const images = [slide({ tilesPath: 'species-tiles/x/A-D' }), slide({ tilesPath: 'species-tiles/x/A-V' })];
  const usesOsd = (ctx: object, _currentIndex: number) =>
    PnwmImageSlideshow.prototype._usesOsd.call({ ...ctx, _currentIndex });
  const failingContext = () => {
    let synced = 0;
    const ctx = {
      highResAvailable: true, _images: images, _currentImage: PnwmImageSlideshow.prototype._currentImage,
      _currentIndex: 0, _osdTilesPath: 'species-tiles/x/A-D', _failedTiles: new Set<string>(),
      _syncViewer: async () => { synced++; },
    };
    return { ctx, synced: () => synced };
  };

  it('shows that photograph as a plain image and leaves the others to their tiles', () => {
    const { ctx, synced } = failingContext();
    PnwmImageSlideshow.prototype._tilesFailed.call(ctx);
    assert.equal(synced(), 1);
    assert.equal(usesOsd(ctx, 0), false);
    assert.equal(usesOsd(ctx, 1), true);
  });

  it('puts the failure down to the tile set asked for, not the slide now showing', () => {
    const { ctx } = failingContext();
    ctx._currentIndex = 1;
    PnwmImageSlideshow.prototype._tilesFailed.call(ctx);
    assert.equal(usesOsd(ctx, 0), false);
    assert.equal(usesOsd(ctx, 1), true);
  });
});

describe('_destroyViewer', () => {
  const inViewer = {};
  const destroyWithFocusOn = (focused: object | null) => {
    let destroyed = 0;
    let refocused = 0;
    const ctx = {
      _osdViewer: { destroy: () => { destroyed++; } } as object | null,
      shadowRoot: {
        activeElement: focused,
        querySelector: (selector: string) => selector === '#osd-viewer'
          ? { contains: (el: object | null) => el === inViewer }
          : { focus: () => { refocused++; } },
      },
    };
    PnwmImageSlideshow.prototype._destroyViewer.call(ctx);
    assert.equal(destroyed, 1);
    assert.equal(ctx._osdViewer, null);
    return refocused;
  };

  it('moves focus to the close button when it was inside the viewer', () => {
    assert.equal(destroyWithFocusOn(inViewer), 1);
  });

  it('leaves focus alone when it was outside the viewer', () => {
    assert.equal(destroyWithFocusOn({}), 0);
    assert.equal(destroyWithFocusOn(null), 0);
  });
});

describe('_specimenLine', () => {
  it('names the specimen and view when both are known', () => {
    assert.equal(PnwmImageSlideshow.prototype._specimenLine.call({}, { specimen: 'A', view: 'Dorsal' }), 'Specimen A · Dorsal');
  });
  it('is empty for a photograph with no specimen letter', () => {
    assert.equal(PnwmImageSlideshow.prototype._specimenLine.call({}, { view: 'Dorsal' }), '');
  });
});

describe('view-to-label mapping', () => {
  const label = (view: string) => view === 'D' ? 'Dorsal' : 'Ventral';

  it('maps D to Dorsal', () => {
    assert.equal(label('D'), 'Dorsal');
  });

  it('maps V to Ventral', () => {
    assert.equal(label('V'), 'Ventral');
  });
});

describe('_hideLightbox', () => {
  it('closes the lightbox, tears down the OSD viewer, and removes inert from trapped elements', () => {
    let destroyed = false;
    const removed: string[] = [];
    const makeEl = (id: string) => ({ removeAttribute: (attr: string) => { if (attr === 'inert') removed.push(id); } });
    const ctx = {
      _osdViewer: { destroy: () => { destroyed = true; } },
      _lightboxOpen: true,
      _inertedElements: [makeEl('a'), makeEl('b'), makeEl('c')],
      // Focus restore is deferred to the next render (the opener is inside the
      // still-inert .slideshow), so the context needs Lit's updateComplete.
      _lightboxOpener: null,
      _cancelRecord: () => {},
      _failedTiles: new Set(['species-tiles/x/A-D']),
      updateComplete: Promise.resolve(true),
    };

    PnwmImageSlideshow.prototype._hideLightbox.call(ctx);

    assert.equal(ctx._failedTiles.size, 0, 'the next opening should try the tiles again');
    assert.equal(ctx._lightboxOpen, false, 'lightbox should be marked closed');
    assert.equal(ctx._osdViewer, null, 'OSD viewer reference should be cleared');
    assert.deepEqual(removed, ['a', 'b', 'c'], 'inert should be removed from every trapped element');
    assert.deepEqual(ctx._inertedElements, [], 'inerted-elements list should be emptied');
    assert.equal(destroyed, true, 'OSD viewer destroy() should be called');
  });

  it('does not throw when there is no OSD viewer and nothing was inerted', () => {
    const ctx = {
      _osdViewer: null,
      _lightboxOpen: true,
      _inertedElements: [],
      _lightboxOpener: null,
      _cancelRecord: () => {},
      updateComplete: Promise.resolve(true),
    };
    assert.doesNotThrow(() => PnwmImageSlideshow.prototype._hideLightbox.call(ctx));
    assert.equal(ctx._lightboxOpen, false);
  });

  it('restores focus to the opener once the re-render has cleared inert', async () => {
    let focused = false;
    const ctx = {
      _osdViewer: null,
      _lightboxOpen: true,
      _inertedElements: [],
      _cancelRecord: () => {}, _lightboxOpener: { isConnected: true, focus: () => { focused = true; } },
      updateComplete: Promise.resolve(true),
    };

    PnwmImageSlideshow.prototype._hideLightbox.call(ctx);

    assert.equal(focused, false, 'focus must not be restored before the render flushes');
    assert.equal(ctx._lightboxOpener, null, 'opener reference should be released synchronously');
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(focused, true, 'opener should be refocused after updateComplete resolves');
  });

  it('does not refocus an opener that has left the document', async () => {
    let focused = false;
    const ctx = {
      _osdViewer: null,
      _lightboxOpen: true,
      _inertedElements: [],
      _cancelRecord: () => {}, _lightboxOpener: { isConnected: false, focus: () => { focused = true; } },
      updateComplete: Promise.resolve(true),
    };

    PnwmImageSlideshow.prototype._hideLightbox.call(ctx);
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(focused, false);
  });
});

// A stand-in for the browser's history: `state` changes on back() only when the test says
// the browser has got there.
function fakeHistory(state: unknown) {
  const fake = {
    state, backs: 0, pushes: 0,
    back() { this.backs++; },
    pushState(next: unknown) { this.pushes++; this.state = next; },
    replaceState(next: unknown) { this.state = next; },
  };
  Object.defineProperty(globalThis, 'history', { value: fake, configurable: true });
  return fake;
}

describe('the viewer and the history entry', () => {
  afterEach(() => {
    mock.timers.reset();
    Reflect.deleteProperty(globalThis, 'history');
  });

  const open = withViewerPhoto({ kept: 1 }, 'a-b', 0);

  it('adds one entry when opened, keeping what the entry already holds', () => {
    const fake = fakeHistory({ kept: 1 });
    const ctx = { slug: 'a-b', _currentIndex: 2, _matchHistory: () => {} };
    PnwmImageSlideshow.prototype._openLightbox.call(ctx);
    assert.equal(fake.pushes, 1);
    assert.deepEqual(fake.state, withViewerPhoto({ kept: 1 }, 'a-b', 2));
  });

  it('goes back once to close, however often it is asked before the browser gets there', () => {
    const fake = fakeHistory(open);
    const ctx = { slug: 'a-b', _goingBack: false, _writePhoto: () => {}, _hideLightbox: () => { throw new Error('popstate does the hiding'); } };
    PnwmImageSlideshow.prototype._closeLightbox.call(ctx);
    PnwmImageSlideshow.prototype._closeLightbox.call(ctx);
    assert.equal(fake.backs, 1);
  });

  // A slideshow with the viewer open on the first photograph, using the real methods
  // wherever no browser is needed.
  const openViewer = () => {
    const proto = PnwmImageSlideshow.prototype;
    return {
      slug: 'a-b', _images: [slide(), slide(), slide(), slide()], _currentIndex: 0,
      _lightboxOpen: true, _goingBack: false, _recordTimer: null, _inertedElements: [],
      _osdViewer: null, _lightboxOpener: null, updateComplete: Promise.resolve(true),
      _syncViewer: async () => {},
      _recordPhoto: proto._recordPhoto, _writePhoto: proto._writePhoto, _cancelRecord: proto._cancelRecord,
      _hideLightbox: proto._hideLightbox, _matchHistory: proto._matchHistory,
      _closeLightbox: proto._closeLightbox, _nextImage: proto._nextImage,
      _openLightbox: proto._openLightbox,
      async _showLightbox() { this._lightboxOpen = true; },
    };
  };

  it('writes only the last photograph, once the reader stops stepping, adding no entry', () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    const fake = fakeHistory(open);
    const writes = mock.method(fake, 'replaceState');
    const ctx = openViewer();
    for (let step = 0; step < 3; step++) {
      ctx._nextImage();
      mock.timers.tick(RECORD_DELAY_MS - 1);
    }
    assert.equal(writes.mock.callCount(), 0, 'each step restarts the delay');
    mock.timers.tick(1);
    assert.equal(writes.mock.callCount(), 1);
    assert.deepEqual(fake.state, withViewerPhoto({ kept: 1 }, 'a-b', 3));
    assert.equal(fake.pushes, 0);
  });

  it('writes at once when closing, so the entry holds the last photograph', () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    const fake = fakeHistory(open);
    const ctx = openViewer();
    ctx._nextImage();
    ctx._closeLightbox();
    assert.deepEqual(fake.state, withViewerPhoto({ kept: 1 }, 'a-b', 1));
    assert.equal(fake.backs, 1);
  });

  it('drops a pending write when Back has changed the entry', () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    const fake = fakeHistory(open);
    const ctx = openViewer();
    ctx._nextImage();
    fake.state = { kept: 1 };
    ctx._matchHistory();
    mock.timers.tick(RECORD_DELAY_MS);
    assert.deepEqual(fake.state, { kept: 1 });
    assert.equal(ctx._lightboxOpen, false);
  });

  it('never writes onto an entry that is not the viewer\'s', () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    const fake = fakeHistory(open);
    const ctx = openViewer();
    ctx._nextImage();
    fake.state = { kept: 1 };
    mock.timers.tick(RECORD_DELAY_MS);
    assert.deepEqual(fake.state, { kept: 1 });
  });

  it('carries on when the browser refuses to replace the entry', () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    const fake = fakeHistory(open);
    fake.replaceState = () => { throw new DOMException('too many calls', 'SecurityError'); };
    const ctx = openViewer();
    ctx._nextImage();
    assert.doesNotThrow(() => mock.timers.tick(RECORD_DELAY_MS));
    ctx._nextImage();
    assert.doesNotThrow(() => ctx._closeLightbox());
    assert.equal(fake.backs, 1);
  });

  it('opens and closes when the browser refuses to add an entry', () => {
    const fake = fakeHistory({ kept: 1 });
    fake.pushState = () => { throw new DOMException('too many calls', 'SecurityError'); };
    const ctx = openViewer();
    ctx._lightboxOpen = false;
    ctx._openLightbox();
    assert.equal(ctx._lightboxOpen, true);
    ctx._closeLightbox();
    assert.equal(ctx._lightboxOpen, false);
    assert.equal(fake.backs, 0, 'there is no entry to go back from');
    assert.deepEqual(fake.state, { kept: 1 });
  });

  it('hides the viewer on an entry that does not have it open', () => {
    fakeHistory({ kept: 1 });
    let hidden = false;
    const ctx = { slug: 'a-b', _images: [slide()], _lightboxOpen: true, _cancelRecord: () => {},
      _hideLightbox: () => { hidden = true; } };
    PnwmImageSlideshow.prototype._matchHistory.call(ctx);
    assert.equal(hidden, true);
  });

  it('shows the recorded photograph, or the last one if there are now fewer', () => {
    fakeHistory(withViewerPhoto(null, 'a-b', 5));
    let shown = 0;
    const ctx = { slug: 'a-b', _images: [slide(), slide()], _currentIndex: 0, _lightboxOpen: false, _cancelRecord: () => {},
      _showLightbox: async () => { shown++; } };
    PnwmImageSlideshow.prototype._matchHistory.call(ctx);
    assert.equal(ctx._currentIndex, 1);
    assert.equal(shown, 1);
  });
});

describe('_handleKeydown', () => {
  const makeCtx = (open: boolean) => {
    let closed = false;
    const ctx = {
      _lightboxOpen: open,
      _images: [],
      _closeLightbox() { closed = true; },
    };
    return { ctx, wasClosed: () => closed };
  };

  it('closes the lightbox when Escape is pressed and the lightbox is open', () => {
    const { ctx, wasClosed } = makeCtx(true);
    PnwmImageSlideshow.prototype._handleKeydown.call(ctx, { key: 'Escape' } as KeyboardEvent);
    assert.equal(wasClosed(), true);
  });

  it('ignores Escape when the lightbox is closed', () => {
    const { ctx, wasClosed } = makeCtx(false);
    PnwmImageSlideshow.prototype._handleKeydown.call(ctx, { key: 'Escape' } as KeyboardEvent);
    assert.equal(wasClosed(), false);
  });
});
