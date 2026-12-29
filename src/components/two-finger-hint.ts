/**
 * The hint shown when a reader drags the occurrence map or the plate viewer with one
 * finger: that finger scrolls the page, and two move the surface (ADR 0068).
 *
 * Only the hint is shared. Each surface arranges in its own component for the browser to
 * scroll the page, because Leaflet and OpenSeadragon need different settings for it.
 *
 * It listens for touch events, which a mouse never sends, and which keep arriving while
 * the browser scrolls the page (its pointer events are cancelled as soon as it starts).
 */

/** How far, in CSS pixels, a finger travels before it is dragging rather than tapping. */
const DRAG_THRESHOLD = 10;

/** How long the hint stays after the finger last moved. */
const HINT_MS = 1500;

interface Point {
  clientX: number;
  clientY: number;
}

export interface OneFingerDrag {
  /** Call with every finger on the screen when one lands. */
  start(touches: ArrayLike<Point>): void;
  /** Call when fingers move. True while the gesture is a drag made with one finger only. */
  move(touches: ArrayLike<Point>): boolean;
}

/**
 * Tell a one-finger drag from a tap and from a two-finger gesture. A gesture that has had
 * a second finger on the screen never counts, even after that finger is lifted.
 */
export function oneFingerDrag(): OneFingerDrag {
  let origin: Point | null = null;
  return {
    start(touches) {
      const first = touches.length === 1 ? touches[0] : undefined;
      origin = first ? { clientX: first.clientX, clientY: first.clientY } : null;
    },
    move(touches) {
      const first = touches.length === 1 ? touches[0] : undefined;
      if (!first) origin = null;
      if (!origin || !first) return false;
      return Math.hypot(first.clientX - origin.clientX, first.clientY - origin.clientY) >= DRAG_THRESHOLD;
    },
  };
}

export interface TwoFingerHintOptions {
  /** The words of the hint. */
  message: string;
  /** The positioned element the hint covers. Read when the hint is first shown. */
  cover: () => HTMLElement;
  /** False while one finger moves the surface itself, so there is nothing to explain. */
  active?: () => boolean;
  /** Aborting it removes the hint and its listeners, for a surface that outlives its use. */
  signal?: AbortSignal;
}

function createHint(message: string): HTMLDivElement {
  const hint = document.createElement('div');
  hint.className = 'pnwm-gesture-hint';
  hint.textContent = message;
  // A screen reader user moves the page with gestures of their own, and would otherwise
  // hear this on every swipe that crossed the map or plate.
  hint.setAttribute('aria-hidden', 'true');
  // Inline, because the plate viewer's hint is inside a shadow root and the map's is not.
  // White on this shade keeps a contrast above 4.5:1 even over a white background.
  hint.style.cssText =
    'position:absolute;inset:0;z-index:1001;display:flex;align-items:center;justify-content:center;' +
    'box-sizing:border-box;padding:1.5rem;text-align:center;text-wrap:balance;font-size:1.1rem;line-height:1.4;' +
    'color:#fff;background:rgba(0,0,0,0.65);pointer-events:none;opacity:0;';
  if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    hint.style.transition = 'opacity 0.3s ease';
  }
  return hint;
}

export interface TwoFingerHint {
  /** Take the hint off the screen now. The next one-finger drag shows it again. */
  hide(): void;
}

/** Show the hint over `surface` whenever one finger is dragged on it. */
export function showTwoFingerHint(surface: HTMLElement, options: TwoFingerHintOptions): TwoFingerHint {
  const { signal } = options;
  const drag = oneFingerDrag();
  let hint: HTMLDivElement | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const hide = (): void => {
    clearTimeout(timer);
    if (!hint) return;
    hint.style.opacity = '0';
    delete hint.dataset['shown'];
  };

  const show = (): void => {
    if (!hint) {
      hint = createHint(options.message);
      options.cover().appendChild(hint);
      // Apply the starting opacity before changing it, or the first showing cannot fade in.
      void hint.offsetWidth;
    }
    hint.style.opacity = '1';
    hint.dataset['shown'] = '';
    clearTimeout(timer);
    timer = setTimeout(hide, HINT_MS);
  };

  surface.addEventListener('touchstart', (e) => {
    drag.start(e.touches);
    if (e.touches.length > 1) hide();
  }, { passive: true, signal });
  surface.addEventListener('touchmove', (e) => {
    if (drag.move(e.touches) && (options.active?.() ?? true)) show();
  }, { passive: true, signal });
  signal?.addEventListener('abort', () => {
    clearTimeout(timer);
    hint?.remove();
  });
  return { hide };
}
