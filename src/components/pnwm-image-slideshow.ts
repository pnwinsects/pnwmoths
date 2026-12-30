import { LitElement, html, css, type PropertyDeclarations, type CSSResult, type TemplateResult, type PropertyValues } from 'lit';
import { viewerPhoto, withViewerPhoto } from './viewer-history.ts';

/**
 * One slide, read from a light-DOM <figure>. A figure that carries `data-tiles-path` is a
 * high-resolution tile set and opens in the deep-zoom viewer; one without is a catalogued
 * photograph and opens as a plain image. Both kinds sit in the same strip, because a
 * species account shows its tiles AND the catalogued photographs no tile covers
 * (ADR 0041) — the viewer is chosen per slide, never per page.
 */
export interface SlideImage {
  src: string;
  thumb: string;
  alt: string;
  /** DZI path under the CDN base, without the `.dzi` suffix; '' for a plain photograph. */
  tilesPath: string;
  specimen: string;
  view: string;
  photographer: string;
  license: string;
  locality: string;
  state: string;
  elevation: string;
  year: string;
  month: string;
  day: string;
  collector: string;
  subspecies: string;
}

/**
 * How long a reader has to stop stepping before the photograph is written to the history
 * entry. Safari refuses history writes past about 100 in a short time, and counts them for
 * the whole page, so a held arrow key must not write one for every step (ADR 0067).
 */
export const RECORD_DELAY_MS = 300;

export class PnwmImageSlideshow extends LitElement {
  static properties: PropertyDeclarations = {
    slug: { type: String },
    _currentIndex: { state: true },
    _lightboxOpen: { state: true },
    _images: { attribute: false, state: true },
    _stripOverflows: { state: true },
    _failedTiles: { attribute: false, state: true },
    highResAvailable: { type: Boolean, attribute: 'high-res-available' },
    cdnBaseUrl: { type: String, attribute: 'cdn-base-url' },
    prefixUrl: { type: String, attribute: 'prefix-url' },
  };

  static styles: CSSResult = css`
    :host { display: block; }
    .slideshow { position: relative; }
    .slide { text-align: center; }
    /* The main image is a real button so it is keyboard-operable (Enter/Space
       open the lightbox), not a bare <img> with a click handler. */
    .slide-trigger {
      display: inline-block;
      max-width: 100%;
      padding: 0;
      border: none;
      background: none;
      cursor: pointer;
    }
    .slide-trigger img { max-width: 100%; height: auto; display: block; }
    .slide-trigger:focus-visible {
      outline: 2px solid var(--pico-primary);
      outline-offset: 2px;
    }
    .controls {
      display: flex;
      justify-content: center;
      align-items: center;
      gap: 8px;
      margin-top: 8px;
    }
    .controls button { min-width: 44px; min-height: 44px; }
    .controls button[hidden] { display: none; }
    .thumbnail-strip {
      display: flex;
      gap: 4px;
      overflow-x: auto;
      scroll-behavior: smooth;
      scrollbar-width: none;
      margin-top: 8px;
    }
    .thumbnail-strip::-webkit-scrollbar { display: none; }
    .thumbnail {
      flex-shrink: 0;
      height: 93px;
      width: auto;
      border: 2px solid transparent;
      cursor: pointer;
      padding: 0;
      background: none;
    }
    .thumbnail[aria-current="true"] {
      border-color: var(--pico-primary);
    }
    .thumbnail img {
      height: 93px;
      width: auto;
      display: block;
    }
    .caption-line { margin: 2px 0; font-size: 0.875rem; color: var(--pico-muted-color); text-align: center; }
    .osd-viewer {
      width: 90vw;
      height: 70vh;
      min-height: 400px;
      background: #111;
    }
    .lightbox {
      position: fixed;
      inset: 0;
      background: rgba(0, 0, 0, 0.85);
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      z-index: 9000;
    }
    .lightbox img {
      max-width: 90vw;
      max-height: 90vh;
      object-fit: contain;
    }
    .lightbox-close {
      position: absolute;
      top: 16px;
      right: 16px;
      width: 44px;
      height: 44px;
      background: transparent;
      border: none;
      color: white;
      font-size: 24px;
      cursor: pointer;
      z-index: 1;
    }
    .lightbox-prev, .lightbox-next {
      position: absolute;
      top: 50%;
      transform: translateY(-50%);
      width: 44px;
      height: 44px;
      background: rgba(0, 0, 0, 0.5);
      border: none;
      color: #ffffff;
      font-size: 20px;
      cursor: pointer;
      z-index: 1;
    }
    .lightbox-prev { left: 16px; }
    .lightbox-next { right: 16px; }
    .lightbox-prev:hover, .lightbox-next:hover,
    .lightbox-prev:focus, .lightbox-next:focus {
      background: rgba(0, 0, 0, 0.7);
      outline: 2px solid var(--pico-primary);
    }
    @media (prefers-reduced-motion: reduce) {
      .thumbnail-strip { scroll-behavior: auto; }
      .thumbnail { transition: none; }
    }
  `;

  declare slug: string;
  declare _currentIndex: number;
  declare _lightboxOpen: boolean;
  declare _images: SlideImage[];
  declare _stripOverflows: boolean;
  declare highResAvailable: boolean;
  declare cdnBaseUrl: string;
  declare prefixUrl: string;
  declare _osdViewer: import('openseadragon').Viewer | null;
  // Bumped by every _syncViewer call; a sync that awaited and finds a newer one bails.
  declare _syncGeneration: number;
  // The tile set `_osdViewer` was last pointed at, so that a failure is put down to the
  // photograph that was asked for and not to the one the reader has since stepped to.
  declare _osdTilesPath: string;
  // Tile sets whose description failed to load since the lightbox was opened. Their
  // photographs are shown as plain images until it is closed.
  declare _failedTiles: ReadonlySet<string>;
  declare _resizeObserver: ResizeObserver | null;
  declare _inertedElements: Element[];
  // Element that had focus when the lightbox opened, so it can be restored on close
  declare _lightboxOpener: HTMLElement | null;
  // True between asking the browser to go back and the arrival of `popstate`
  declare _goingBack: boolean;
  // Pending write of the photograph to the history entry, or null
  declare _recordTimer: ReturnType<typeof setTimeout> | null;
  declare _boundWritePhoto: () => void;
  declare _boundMatchHistory: () => void;
  declare _boundHandlePageshow: (e: PageTransitionEvent) => void;
  // Bound keydown listener stored as instance field for symmetric add/remove
  declare _boundHandleKeydown: (e: KeyboardEvent) => void;

  constructor() {
    super();
    this.slug = '';
    this._currentIndex = 0;
    this._lightboxOpen = false;
    this._images = [];
    this._stripOverflows = false;
    this._resizeObserver = null;
    this._inertedElements = [];
    this._osdViewer = null;
    this._syncGeneration = 0;
    this._osdTilesPath = '';
    this._failedTiles = new Set();
    this._lightboxOpener = null;
    this._goingBack = false;
    this._recordTimer = null;
    this._boundWritePhoto = () => this._writePhoto();
    this._boundMatchHistory = this._matchHistory.bind(this);
    this._boundHandlePageshow = (e) => { if (e.persisted) this._matchHistory(); };
    this.highResAvailable = false;
    this.cdnBaseUrl = '';
    this.prefixUrl = '';
    this._boundHandleKeydown = this._handleKeydown.bind(this);
  }

  connectedCallback(): void {
    super.connectedCallback();

    // Extract image data from light DOM figure children (only figures with an img)
    const figures = Array.from(this.querySelectorAll(':scope > figure'));
    this._images = figures.flatMap(fig => {
      const img = fig.querySelector('img');
      if (!img) return [];
      const figcaption = fig.querySelector('figcaption');
      return [{
        src: img.getAttribute('src') || '',
        // The strip renders at 93px tall; templates supply a small pre-generated
        // thumbnail so it does not download the full-size image (ADR 0022).
        thumb: img.dataset.thumb || img.getAttribute('src') || '',
        alt: img.getAttribute('alt') || '',
        tilesPath: img.dataset.tilesPath || '',
        specimen: img.dataset.specimen || '',
        view: img.dataset.view || '',
        photographer: img.dataset.photographer || (figcaption ? figcaption.textContent?.trim() ?? '' : ''),
        license: img.dataset.license || '',
        locality: img.dataset.locality || '',
        state: img.dataset.state || '',
        elevation: img.dataset.elevation || '',
        year: img.dataset.year || '',
        month: img.dataset.month || '',
        day: img.dataset.day || '',
        collector: img.dataset.collector || '',
        subspecies: img.dataset.subspecies || '',
      }];
    });

    // Hide static figures once JS component takes over
    if (this._images.length > 0) {
      figures.forEach(f => { (f as HTMLElement).style.display = 'none'; });
    }

    document.addEventListener('keydown', this._boundHandleKeydown);
    window.addEventListener('popstate', this._boundMatchHistory);
    window.addEventListener('pageshow', this._boundHandlePageshow);
    // Leaving the page must not lose a photograph still waiting to be written. (Chromium
    // drops a write made here during a reload; ADR 0067 says why that is accepted.)
    window.addEventListener('pagehide', this._boundWritePhoto);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    document.removeEventListener('keydown', this._boundHandleKeydown);
    window.removeEventListener('popstate', this._boundMatchHistory);
    window.removeEventListener('pageshow', this._boundHandlePageshow);
    window.removeEventListener('pagehide', this._boundWritePhoto);
    this._cancelRecord();
    this._resizeObserver?.disconnect();
    this._inertedElements.forEach(el => el.removeAttribute('inert'));
    this._inertedElements = [];
  }

  firstUpdated(): void {
    // A page loaded again (a reload, or a tab the browser had discarded) can be on an
    // entry that has the viewer open.
    this._matchHistory();
    const strip = this.shadowRoot?.querySelector('.thumbnail-strip');
    if (!strip) return;
    this._resizeObserver = new ResizeObserver(() => {
      const overflows = strip.scrollWidth > strip.clientWidth;
      if (overflows !== this._stripOverflows) {
        this._stripOverflows = overflows;
      }
    });
    this._resizeObserver.observe(strip);
  }

  _scrollBehavior(): ScrollBehavior {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
  }

  updated(changedProperties: PropertyValues): void {
    if (changedProperties.has('_currentIndex')) this._revealActiveThumbnail();
  }

  /**
   * Scroll the thumbnail strip, sideways and only as far as needed, until the current photo's
   * thumbnail is inside it. Not `scrollIntoView`, which also scrolls the page: this runs on the
   * first render, so on a phone the page opened part-way down (#492).
   */
  _revealActiveThumbnail(): void {
    const strip = this.shadowRoot?.querySelector('.thumbnail-strip');
    const thumb = strip?.querySelector('.thumbnail[aria-current="true"]');
    if (!strip || !thumb) return;
    const view = strip.getBoundingClientRect();
    const box = thumb.getBoundingClientRect();
    // How far the thumbnail sticks out: negative to the left, positive to the right.
    const left = Math.min(0, box.left - view.left) + Math.max(0, box.right - view.right);
    // Called even when "left" is 0: that stops a smooth scroll of the strip still under way, which
    // would otherwise carry on and hide a thumbnail the reader has just picked.
    strip.scrollBy({ left, behavior: this._scrollBehavior() });
  }

  _handleKeydown(e: KeyboardEvent): void {
    if (e.key === 'Escape' && this._lightboxOpen) {
      this._closeLightbox();
    } else if (e.key === 'ArrowLeft' && this._lightboxOpen) {
      if (this._images.length > 1) this._prevImage();
    } else if (e.key === 'ArrowRight' && this._lightboxOpen) {
      if (this._images.length > 1) this._nextImage();
    }
  }

  // The viewer is open exactly when the current history entry says so (ADR 0067), so
  // that Back closes it and Forward opens it again. Opening adds an entry, closing goes
  // back one, and only _matchHistory shows or hides the viewer in answer.

  /** Open the viewer on the photograph in the main slot. */
  _openLightbox(): void {
    if (viewerPhoto(history.state, this.slug) === null) {
      try {
        history.pushState(withViewerPhoto(history.state, this.slug, this._currentIndex), '');
      } catch {
        // The browser refused the entry. Open without one: Back will leave the page, but
        // the close button and Escape still close the viewer.
        void this._showLightbox();
        return;
      }
    }
    this._matchHistory();
  }

  /** Make the viewer match the current history entry. */
  _matchHistory(): void {
    this._goingBack = false;
    // The entry may have changed, and a write still pending belongs to the one before.
    this._cancelRecord();
    const photo = viewerPhoto(history.state, this.slug);
    if (photo === null || this._images.length === 0) {
      if (this._lightboxOpen) this._hideLightbox();
      return;
    }
    // The page may have been rebuilt with fewer photographs since the entry was written.
    const index = Math.min(photo, this._images.length - 1);
    const moved = index !== this._currentIndex;
    this._currentIndex = index;
    if (!this._lightboxOpen) void this._showLightbox();
    else if (moved) void this._syncViewer();
  }

  /** Close the viewer, leaving the history as it was before the viewer opened. */
  _closeLightbox(): void {
    if (viewerPhoto(history.state, this.slug) === null) {
      this._hideLightbox();
      return;
    }
    // history.state changes only once the browser has gone back, so a second Escape or
    // press before then would otherwise go back again, off the species page.
    if (this._goingBack) return;
    // Write now, while the viewer's entry is still current, so Forward reopens on this one.
    this._writePhoto();
    this._goingBack = true;
    history.back();
  }

  /** Record the photograph in the viewer's history entry once the reader stops stepping. */
  _recordPhoto(): void {
    if (!this._lightboxOpen) return;
    this._cancelRecord();
    this._recordTimer = setTimeout(() => this._writePhoto(), RECORD_DELAY_MS);
  }

  /** Make the pending write now, if there is one and the current entry is still the viewer's. */
  _writePhoto(): void {
    if (this._recordTimer === null) return;
    this._cancelRecord();
    if (viewerPhoto(history.state, this.slug) === null) return;
    try {
      history.replaceState(withViewerPhoto(history.state, this.slug, this._currentIndex), '');
    } catch {
      // The browser refused. The entry keeps the photograph it had.
    }
  }

  _cancelRecord(): void {
    if (this._recordTimer !== null) clearTimeout(this._recordTimer);
    this._recordTimer = null;
  }

  async _showLightbox(): Promise<void> {
    this._lightboxOpen = true;
    // Focus returns here on close (WCAG 2.4.3). The main photograph is the only control
    // that opens the viewer; when Forward or a reload opens it, nothing was pressed.
    this._lightboxOpener = this.shadowRoot?.querySelector<HTMLElement>('.slide-trigger') ?? null;
    // The ancestor walk below cannot inert the host (that would take our own
    // lightbox with it), so the slideshow underneath is inerted separately via
    // `?inert=${this._lightboxOpen}` in render() — otherwise Tab reaches the
    // trigger and thumbnail strip sitting behind the overlay.
    //
    // Inert every sibling on the way up to and INCLUDING <body>'s own children, so
    // the header nav, partners banner and footer are all taken out of the tab
    // order — not just the ancestors between us and <body>. The host itself is
    // skipped at each level so our own shadow DOM stays reachable.
    // Previously this stopped one level short (`parentElement.tagName !== 'BODY'`),
    // which let Tab walk straight out of the open lightbox into the partner links.
    let node: Element = this;
    while (node.parentElement) {
      Array.from(node.parentElement.children).forEach(sibling => {
        if (sibling !== node && !sibling.hasAttribute('inert')) {
          sibling.setAttribute('inert', '');
          this._inertedElements.push(sibling);
        }
      });
      if (node.parentElement.tagName === 'BODY') break;
      node = node.parentElement;
    }
    await this.updateComplete;
    const closeBtn = this.shadowRoot?.querySelector('.lightbox-close') as HTMLElement | null;
    if (closeBtn) closeBtn.focus();

    await this._syncViewer();
  }

  /** The slide the lightbox is showing, or null before any figure has been read. */
  _currentImage(): SlideImage | null {
    return this._images[this._currentIndex] ?? this._images[0] ?? null;
  }

  /** Whether the current slide opens in the deep-zoom viewer rather than as a plain image. */
  _usesOsd(): boolean {
    const tilesPath = this._currentImage()?.tilesPath ?? '';
    return this.highResAvailable && tilesPath !== '' && !this._failedTiles.has(tilesPath);
  }

  /**
   * Bring the viewer into line with the current slide: create it or re-point it when
   * the slide is a tile set, tear it down when the slide is a plain photograph or a tile
   * set that has failed to open. Called
   * after the lightbox opens and after every step through it, so a strip that mixes
   * tiled specimens with catalogued photographs (ADR 0041) never shows one kind of
   * slide through the other's viewer.
   *
   * Two awaits sit between deciding and acting — Lit's render and the OpenSeadragon
   * import, which is a network fetch the first time. A keypress or a close during either
   * would otherwise let this call create or re-point a viewer for a slide that is no
   * longer current. Every call takes a generation number; after each await, a call that
   * is no longer the latest stops, and the latest one re-reads the slide it is for.
   */
  async _syncViewer(): Promise<void> {
    const generation = ++this._syncGeneration;
    const stale = (): boolean => generation !== this._syncGeneration || !this._lightboxOpen;
    if (!this._lightboxOpen) return;
    if (!this._usesOsd()) {
      this._destroyViewer();
      return;
    }
    await this.updateComplete;
    if (stale()) return;
    const current = this._currentImage();
    if (!current || !this._usesOsd()) return;
    const viewerEl = this.shadowRoot?.querySelector('#osd-viewer') as HTMLElement | null;
    if (!viewerEl) return;
    // A viewer is re-pointed only once it has opened what it was last asked for. While a
    // request is still out it is replaced instead: in OpenSeadragon 6.1 a viewer given a
    // second tile set can still report the first one's failure, over the second.
    if (this._osdViewer && !this._osdViewer.isOpen()) this._destroyViewer();
    if (this._osdViewer) {
      this._osdTilesPath = current.tilesPath;
      // OSD open() accepts a DZI URL string at runtime; the string overload is declared in src/types/openseadragon.d.ts
      this._osdViewer.open(this._buildDziUrl(current.tilesPath));
      return;
    }
    const { default: OpenSeadragon } = await import('openseadragon');
    // The import is the long await. Re-read everything: the slide, whether it still
    // wants a viewer, and whether another call created one meanwhile.
    if (stale() || this._osdViewer) return;
    const latest = this._currentImage();
    if (!latest || !this._usesOsd()) return;
    this._osdTilesPath = latest.tilesPath;
    this._osdViewer = OpenSeadragon({
      element: viewerEl,
      prefixUrl: this.prefixUrl,
      tileSources: this._buildDziUrl(latest.tilesPath),
      visibilityRatio: 1.0,
      minZoomLevel: 0.5,
      defaultZoomLevel: 0,
      showNavigator: false,
      showRotationControl: false,
    });
    // Raised when a tile description cannot be loaded. destroy() removes this handler, so
    // a viewer that has been closed or replaced reports nothing.
    this._osdViewer.addHandler('open-failed', () => this._tilesFailed());
  }

  /**
   * Show the photograph whose tiles failed as a plain image, which also removes
   * OpenSeadragon's own error message along with the viewer.
   */
  _tilesFailed(): void {
    this._failedTiles = new Set([...this._failedTiles, this._osdTilesPath]);
    void this._syncViewer();
  }

  /**
   * Destroy the deep-zoom viewer while the lightbox stays open. Focus held inside the
   * viewer (its canvas or a zoom button) would fall to <body>, so it goes to the close
   * button. Closing the lightbox does not come through here: it returns focus to the opener.
   */
  _destroyViewer(): void {
    if (!this._osdViewer) return;
    const viewerEl = this.shadowRoot?.querySelector('#osd-viewer');
    // `document.activeElement` would be this component, not the element inside it.
    const hadFocus = viewerEl?.contains(this.shadowRoot?.activeElement ?? null) ?? false;
    this._osdViewer.destroy();
    this._osdViewer = null;
    if (hadFocus) this.shadowRoot?.querySelector<HTMLElement>('.lightbox-close')?.focus();
  }

  _hideLightbox(): void {
    this._cancelRecord();
    this._osdViewer?.destroy();
    this._osdViewer = null;
    // Opening the viewer again tries every tile set again.
    this._failedTiles = new Set();
    this._lightboxOpen = false;
    this._inertedElements.forEach(el => el.removeAttribute('inert'));
    this._inertedElements = [];
    // Return focus to whatever opened the lightbox; without this it stays on the
    // now-removed close button and the browser resets it to <body>, dropping the
    // keyboard user back at the top of the page.
    // Deferred to the next render: the opener sits inside .slideshow, which is
    // still `inert` until this update flushes, and focus() on an element in an
    // inert subtree is silently ignored.
    const opener = this._lightboxOpener;
    this._lightboxOpener = null;
    void this.updateComplete.then(() => {
      if (opener?.isConnected) opener.focus();
    });
  }

  _formatCaption(img: {
    locality?: string;
    state?: string;
    elevation?: string;
    year?: string;
    month?: string;
    day?: string;
    collector?: string;
    photographer?: string;
    license?: string;
  }): string[] {
    const parts: string[] = [];
    const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];

    const locationParts: string[] = [];
    if (img.locality) locationParts.push(img.locality);
    if (img.state) locationParts.push(img.state);
    if (img.elevation) locationParts.push(`${img.elevation} ft.`);
    if (locationParts.length) parts.push(locationParts.join(', '));

    if (img.year) {
      const month = img.month ? parseInt(img.month) : 0;
      const day = img.day ? parseInt(img.day) : 0;
      const dateParts: (string | number)[] = [img.year];
      // noUncheckedIndexedAccess: MONTHS[month - 1] returns string | undefined; non-null assertion
      // safe because month is already range-checked (1..12) in the condition above
      if (month >= 1 && month <= 12) dateParts.unshift(MONTHS[month - 1]!);
      if (day) dateParts.splice(1, 0, day);
      parts.push(dateParts.join(' '));
    }

    if (img.collector) parts.push(`Coll. ${img.collector}`);
    if (img.photographer) {
      const credit = img.license ? `Photo © ${img.photographer} · ${img.license}` : `Photo © ${img.photographer}`;
      parts.push(credit);
    }

    return parts;
  }

  _buildDziUrl(tilesPath: string): string {
    return `${this.cdnBaseUrl}/${tilesPath}.dzi`;
  }

  _prevImage(): void {
    if (this._images.length === 0) return;
    this._currentIndex = (this._currentIndex - 1 + this._images.length) % this._images.length;
    void this._syncViewer();
    this._recordPhoto();
  }

  _nextImage(): void {
    if (this._images.length === 0) return;
    this._currentIndex = (this._currentIndex + 1) % this._images.length;
    void this._syncViewer();
    this._recordPhoto();
  }

  /** "Specimen A · Dorsal" for a slide that names its specimen and view, else ''. */
  _specimenLine(img: { specimen?: string; view?: string }): string {
    if (!img.specimen) return '';
    return img.view ? `Specimen ${img.specimen} · ${img.view}` : `Specimen ${img.specimen}`;
  }

  _scrollLeft(): void {
    const strip = this.shadowRoot?.querySelector('.thumbnail-strip') as HTMLElement | null;
    strip?.scrollBy({ left: -(strip.clientWidth / 2), behavior: this._scrollBehavior() });
  }

  _scrollRight(): void {
    const strip = this.shadowRoot?.querySelector('.thumbnail-strip') as HTMLElement | null;
    strip?.scrollBy({ left: strip.clientWidth / 2, behavior: this._scrollBehavior() });
  }

  render(): TemplateResult {
    // No images parsed from light DOM — fall back to slotted content
    if (this._images.length === 0) {
      return html`<slot></slot>`;
    }

    // noUncheckedIndexedAccess: _images[_currentIndex] returns T | undefined; fallback to [0]
    const current = this._images[this._currentIndex] ?? this._images[0]!;
    const useOsd = this._usesOsd();
    const specimenLine = this._specimenLine(current);
    const captionLines = specimenLine
      ? [specimenLine, ...this._formatCaption(current)]
      : this._formatCaption(current);

    const lightbox = this._lightboxOpen
      ? html`
          <div
            class="lightbox"
            role="dialog"
            aria-modal="true"
            aria-label=${current.alt ? `Full-size photo: ${current.alt}` : 'Full-size photo'}
            @click=${(e: MouseEvent) => { if (e.target === e.currentTarget) this._closeLightbox(); }}
          >
            ${useOsd
              ? html`<div id="osd-viewer" class="osd-viewer"></div>`
              : html`<img src=${current.src} alt=${current.alt}>`}
            ${specimenLine || current.photographer ? html`
              <p class="caption-line">
                ${specimenLine}
                ${specimenLine && current.photographer ? html` &middot; ` : ''}
                ${current.photographer ? html`&copy; ${current.photographer}${current.license ? html` &middot; ${current.license}` : ''}` : ''}
              </p>
            ` : ''}
            ${this._images.length > 1 ? html`
              <button class="lightbox-prev" aria-label="Previous photo" @click=${() => this._prevImage()}>&#x276E;</button>
              <button class="lightbox-next" aria-label="Next photo" @click=${() => this._nextImage()}>&#x276F;</button>
            ` : ''}
            <button
              class="lightbox-close"
              aria-label="Close lightbox"
              @click=${() => this._closeLightbox()}
            >&#x2715;</button>
          </div>
        `
      : '';

    // Single image — no controls
    if (this._images.length === 1) {
      return html`
        <div role="region" aria-label="Species photos" class="slideshow" ?inert=${this._lightboxOpen}>
          <div class="slide">
            <button
              class="slide-trigger"
              aria-label="View full-size photo"
              @click=${() => this._openLightbox()}
            >
              <img
                src=${current.src}
                alt=${current.alt}
                @error=${(e: Event) => console.error(`[pnwmoths] Image failed to load: ${(e.target as HTMLImageElement).src}`)}
              >
            </button>
            ${captionLines.map(line => html`<p class="caption-line">${line}</p>`)}
          </div>
        </div>
        ${lightbox}
      `;
    }

    // Multiple images — thumbnail strip with scroll controls
    return html`
      <div role="region" aria-label="Species photos" class="slideshow" ?inert=${this._lightboxOpen}>
        <div class="slide">
          <button
            class="slide-trigger"
            aria-label="View full-size photo"
            @click=${() => this._openLightbox()}
          >
            <img
              src=${current.src}
              alt=${current.alt}
              @error=${(e: Event) => console.error(`[pnwmoths] Image failed to load: ${(e.target as HTMLImageElement).src}`)}
            >
          </button>
          ${captionLines.map(line => html`<p class="caption-line">${line}</p>`)}
        </div>
        <div class="thumbnail-strip" role="group" aria-label="Photo thumbnails">
          ${this._images.map((img, i) => html`
            <button
              class="thumbnail"
              aria-current=${i === this._currentIndex ? 'true' : 'false'}
              aria-label=${`Photo ${i + 1} of ${this._images.length}: ${img.alt}`}
              @click=${() => { this._currentIndex = i; }}
            ><img src=${img.thumb} alt="" height="93" loading="lazy"></button>
          `)}
        </div>
        <div class="controls">
          <button
            aria-label="Scroll thumbnails left"
            ?hidden=${!this._stripOverflows}
            @click=${() => this._scrollLeft()}
          >&#x2039;</button>
          <button
            aria-label="Scroll thumbnails right"
            ?hidden=${!this._stripOverflows}
            @click=${() => this._scrollRight()}
          >&#x203a;</button>
        </div>
      </div>
      ${lightbox}
    `;
  }
}

customElements.define('pnwm-image-slideshow', PnwmImageSlideshow);
