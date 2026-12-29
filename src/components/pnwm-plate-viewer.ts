import { LitElement, html, css, type PropertyDeclarations, type CSSResult, type TemplateResult } from 'lit';
import { showTwoFingerHint } from './two-finger-hint.ts';

/**
 * Deep-zoom viewer for photographic plates using OpenSeadragon + Zoomify tiles.
 *
 * Usage:
 *   <pnwm-plate-viewer
 *     tiles-url="/pnwmoths/plates/plate-1-drepanidae/"
 *     width="2400"
 *     height="3000">
 *   </pnwm-plate-viewer>
 *
 * OpenSeadragon is dynamically imported so it only loads on pages that
 * actually contain this element (Vite code-splits it automatically).
 */
class PnwmPlateViewer extends LitElement {
  static properties: PropertyDeclarations = {
    tilesUrl: { type: String, attribute: 'tiles-url' },
    prefixUrl: { type: String, attribute: 'prefix-url' },
    width: { type: Number },
    height: { type: Number },
  };

  static styles: CSSResult = css`
    :host { display: block; }
    #viewer {
      width: 100%;
      height: 70vh;
      min-height: 400px;
      background: #111;
    }
  `;

  declare tilesUrl: string;
  declare prefixUrl: string;
  declare width: number;
  declare height: number;
  declare _viewer: import('openseadragon').Viewer | undefined;

  constructor() {
    super();
    this.tilesUrl = '';
    this.prefixUrl = '';
    this.width = 0;
    this.height = 0;
  }

  firstUpdated(): void {
    this._initViewer();
  }

  async _initViewer(): Promise<void> {
    const { default: OpenSeadragon } = await import('openseadragon');
    const viewerEl = this.renderRoot.querySelector<HTMLElement>('#viewer');
    if (!viewerEl) return;
    const viewer = OpenSeadragon({
      element: viewerEl,
      prefixUrl: this.prefixUrl,
      // zoomifytileservice is a valid OSD tile source type at runtime;
      // the @types/openseadragon TileSourceOptions doesn't include tilesUrl so we cast
      tileSources: {
        type: 'zoomifytileservice',
        width: this.width,
        height: this.height,
        tilesUrl: this.tilesUrl,
      } as import('openseadragon').TileSourceOptions,
      visibilityRatio: 1.0,
      minZoomLevel: 0.5,
      defaultZoomLevel: 0,
      showRotationControl: false,
      // On a touch screen one finger scrolls the page and two move and zoom the plate
      // (ADR 0068). OpenSeadragon turns this off in its full-page view, where there is
      // no page to scroll.
      cooperativeGestures: true,
    });
    this._viewer = viewer;

    // The site's own hint replaces OpenSeadragon's, so the map and the plate match.
    viewer.addHandler('canvas-cooperative-gesture', (event) => {
      event.preventDefaultAction = true;
    });
    const hint = showTwoFingerHint(viewerEl, {
      message: 'Use two fingers to move the plate',
      cover: () => viewer.container as HTMLElement,
      active: () => !viewer.isFullPage(),
    });
    // In the full-page view one finger moves the plate, so a hint still up from a swipe
    // just before would be wrong. The full-screen button raises this event too.
    viewer.addHandler('full-page', (event) => {
      if (event.fullPage) hint.hide();
    });
    this._keepWheelZoom(viewer, viewerEl);
  }

  /**
   * `cooperativeGestures` would also make the mouse wheel zoom only with Ctrl or ⌘ held.
   * The wheel is left as it was: it zooms the plate and does not scroll the page.
   */
  _keepWheelZoom(viewer: import('openseadragon').Viewer, viewerEl: HTMLElement): void {
    // OpenSeadragon ignores wheel events that follow each other closely, and in this
    // mode lets those scroll the page.
    viewerEl.addEventListener('wheel', (e) => e.preventDefault(), { passive: false });
    viewer.addHandler('canvas-scroll', (event) => {
      // What OpenSeadragon's own handler does with a wheel event when not cooperative.
      // Its throttle and its preventDefault still run, around this handler.
      event.preventDefaultAction = true;
      // Settings the viewer holds but its type declarations leave out.
      const { zoomPerScroll, gestureSettingsMouse } = viewer as import('openseadragon').Viewer & {
        zoomPerScroll: number;
        gestureSettingsMouse: import('openseadragon').GestureSettings;
      };
      const { viewport } = viewer;
      if (!viewport) return;
      // A plate flipped with the F key is drawn mirrored, so the cursor's place is too.
      if (viewport.getFlip()) event.position.x = viewport.getContainerSize().x - event.position.x;
      if (!gestureSettingsMouse.scrollToZoom) return;
      viewport.zoomBy(
        Math.pow(zoomPerScroll, event.scroll),
        // With no point given, it zooms about the centre.
        gestureSettingsMouse.zoomToRefPoint ? viewport.pointFromPixel(event.position, true) : undefined,
      );
      viewport.applyConstraints();
    });
  }

  render(): TemplateResult {
    return html`<div id="viewer"></div>`;
  }
}

customElements.define('pnwm-plate-viewer', PnwmPlateViewer);
