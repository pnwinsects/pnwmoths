// key-results-grid — Presentational Light DOM Lit component for the /identify/ results grid.
// Receives matched species as reactive props from pnwm-identify; renders three mutually-exclusive
// states: at-rest prompt, active results grid, zero-match empty state.
// Exports pure helpers buildCardUrl + buildCountText for unit testing (Wave 0 contracts).
import { LitElement, html, type TemplateResult, type PropertyDeclarations } from 'lit';
import { repeat } from 'lit/directives/repeat.js';
import type { KeySpecies } from '../types/schemas.ts';
import { derivativeUrl } from '../_lib/derivative-url.ts';
import { photoPath } from '../_lib/photo-path.ts';
import { inView } from './view-transitions.ts';

const CDN_BASE_URL = 'https://moths.pnwinsects.org';

/**
 * Construct a CDN thumbnail URL for a species image.
 *
 * Uses the pre-generated `@320h` derivative (ADR 0022) rather than an optimizer
 * query. The `height` parameter is retained for call-site readability but no longer
 * varies the URL: one 320px-tall thumbnail serves the 93/186/320 slots across the
 * site, and the browser scales it down.
 */
export function buildCardUrl(slug: string, navImage: string, _height: number, navFolder?: string): string {
  return derivativeUrl(CDN_BASE_URL, photoPath({ species_slug: slug, cdn_folder: navFolder, filename: navImage }), '320h');
}

/**
 * Construct the count-line text for the results grid.
 * Exact copy strings locked by D-01/D-03 (UI-SPEC Copywriting Contract).
 *
 * @param hasSelection - true when any character state is selected
 * @param count - number of matched species (ignored when hasSelection is false)
 * @param total - total number of key species (e.g. 1192)
 * @returns e.g. "47 species match" or "Showing all 1,192 species"
 */
export function buildCountText(hasSelection: boolean, count: number, total: number): string {
  if (hasSelection) {
    return `${count.toLocaleString('en-US')} species match`;
  }
  return `Showing all ${total.toLocaleString('en-US')} species`;
}

/** Whether the key matrix, which the matching needs, has arrived. */
export type KeyState = 'loading' | 'ready' | 'failed';

/**
 * The count line while there is a selection the key cannot match yet, or null once it can.
 * A link or a reload ticks characters before the key matrix arrives (#482); without this
 * the grid said "0 species match" and "No species match", which is false, and the count
 * line is read out by screen readers.
 */
export function pendingCountText(hasSelection: boolean, keyState: KeyState): string | null {
  if (!hasSelection) return null;
  if (keyState === 'loading') return 'Finding the species that match…';
  if (keyState === 'failed') return 'The key could not be loaded, so no species can be matched. Reload the page to try again.';
  return null;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

/** Exported for potential test access alongside the registered custom element. */
export class KeyResultsGrid extends LitElement {
  static get properties(): PropertyDeclarations {
    return {
      matchedSpecies: { attribute: false },
      hasSelection:   { type: Boolean },
      matchedCount:   { type: Number },
      totalCount:     { type: Number },
      pathPrefix:     { type: String, attribute: 'path-prefix' },
      keyState:       { attribute: false },
    };
  }

  // Declared, never initialized in the class body: a class field would be defined
  // on the instance and shadow the reactive accessor Lit installs on the prototype,
  // silently killing re-renders. Initialize in the constructor instead. See
  // docs/lessons-learned.md ("Lit reactive properties and class fields").
  declare matchedSpecies: KeySpecies[];
  declare hasSelection: boolean;
  declare matchedCount: number;
  declare totalCount: number;
  declare pathPrefix: string;
  declare keyState: KeyState;

  /** Slugs whose CDN thumbnail failed to load — rendered as the gray placeholder
   *  instead of a broken <img> (GRID-03/SC3: "no broken <img> tags appear in the grid").
   *  Guards against bad/missing nav_image data (e.g. CDN 404s). */
  declare _failedImages: Set<string>;

  constructor() {
    super();
    this.matchedSpecies = [];
    this.hasSelection = false;
    this.matchedCount = 0;
    this.totalCount = 1190;
    this.pathPrefix = '';
    this.keyState = 'ready';
    this._failedImages = new Set<string>();
  }

  /** Light DOM — theme.css .similar-species-placeholder must reach card internals */
  createRenderRoot(): this { return this; }

  /** Mirror pnwm-taxon-browser.ts line 106 */
  get _prefix(): string {
    return this.pathPrefix || '/';
  }

  /** Gray placeholder block shared by no-photo species and load-failed thumbnails. */
  _renderPlaceholder(): TemplateResult {
    return html`<div class="pnwm-krg-placeholder-wrap"><div class="similar-species-placeholder" aria-hidden="true"></div></div>`;
  }

  _onImageError(slug: string): void {
    if (this._failedImages.has(slug)) return;
    this._failedImages.add(slug);
    this.requestUpdate();
  }

  // The thumbnail is decorative (alt=""): the card's own label already names the
  // species, so descriptive alt text made every card announce its binomial twice
  // — 862 duplicated names on a full /identify/ result set (axe image-redundant-alt).
  _renderCard(sp: KeySpecies): TemplateResult {
    return html`
      <a class="pnwm-krg-card" href="${this._prefix}species/${sp.slug}/" data-slug=${sp.slug}>
        ${sp.nav_image && !this._failedImages.has(sp.slug)
          ? html`<img
              src="${buildCardUrl(sp.slug, sp.nav_image, 320, sp.nav_folder)}"
              alt=""
              loading="lazy"
              @error=${() => this._onImageError(sp.slug)}>`
          : this._renderPlaceholder()
        }
        <div class="pnwm-krg-label">
          <em>${sp.genus} ${sp.epithet}</em>${sp.common_name ? html`<br><span class="pnwm-krg-common">${sp.common_name}</span>` : ''}
        </div>
      </a>`;
  }

  /**
   * Name each card in view, so a view transition moves it (theme.css, `.krg-card`).
   * Only cards in view: a selection can match hundreds, and the browser takes a
   * picture of every named element. Cards keep a name they already have, so a card
   * named before a change and moved out of view by it slides out rather than vanishing.
   * The names are set here rather than in a stylesheet because each must be unique.
   */
  nameCardsInView(): void {
    for (const card of this.querySelectorAll<HTMLElement>('a.pnwm-krg-card')) {
      if (card.style.viewTransitionName || !inView(card)) continue;
      card.style.viewTransitionName = `krg-${CSS.escape(card.dataset['slug'] ?? '')}`;
      card.style.viewTransitionClass = 'krg-card';
    }
  }

  /** Take away the names nameCardsInView gave. */
  clearCardNames(): void {
    for (const card of this.querySelectorAll<HTMLElement>('a.pnwm-krg-card')) {
      card.style.viewTransitionName = '';
      card.style.viewTransitionClass = '';
    }
  }

  render(): TemplateResult {
    const total = this.totalCount ?? 1190;
    const count = this.matchedCount ?? 0;
    const countLine = html`<p class="pnwm-krg-count" aria-live="polite" aria-atomic="true">${buildCountText(this.hasSelection, count, total)}</p>`;

    const pending = pendingCountText(this.hasSelection, this.keyState);
    if (pending !== null) {
      return html`<p class="pnwm-krg-count" aria-live="polite" aria-atomic="true">${pending}</p>`;
    }
    if (!this.hasSelection) {
      return html`
        ${countLine}
        <p class="pnwm-krg-prompt">Select characters to narrow the ${total.toLocaleString('en-US')} key species</p>`;
    }
    if (!this.matchedSpecies?.length) {
      return html`
        ${countLine}
        <p class="pnwm-krg-empty">No species match the selected characters</p>
        <button type="button" @click=${() => this.dispatchEvent(new CustomEvent('pnwm-key-clear-all', { bubbles: true }))}>
          Clear all
        </button>`;
    }
    return html`
      ${countLine}
      <div class="pnwm-krg-grid">
        ${repeat(this.matchedSpecies, sp => sp.slug, sp => this._renderCard(sp))}
      </div>`;
  }
}

customElements.define('key-results-grid', KeyResultsGrid);
