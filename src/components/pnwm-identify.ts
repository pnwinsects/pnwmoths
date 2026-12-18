// pnwm-identify — Light-DOM Lit component for the /identify/ filter panel.
// Reads the inlined #key-char-data script, renders 8 default-collapsed
// collapsible categories, tracks selection state, shows per-category count
// badges, provides a sticky "Clear all" reset, and dispatches
// pnwm-key-filter-change on every change.
// Phase 41: placeholder slugs only.
// Phase 42: async matrix fetch, computeMatching wiring, two-column layout, mounts key-results-grid.
import { LitElement, html, type TemplateResult, type PropertyDeclarations } from 'lit';
import type { Character } from '../types/index.ts';
import type { KeyFilterChangeDetail } from '../types/index.ts';
import type { KeyMatrix, KeySpecies } from '../types/schemas.ts';
import { validateKeyMatrix } from './key-matrix-cache.ts';
import { computeMatching, buildQuestionGroups, type QuestionGroups } from '../_lib/key-filter.ts';
import { isQuestionVisible, pruneHiddenSelections } from '../_lib/key-dependencies.ts';
import { searchToSelection, selectionToSearch } from '../_lib/key-url.ts';
import type { KeyResultsGrid } from './key-results-grid.ts';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** category → question → Character[]. Exported for unit tests. */
export type CategoryMap = Map<string, Map<string, Character[]>>;

// ---------------------------------------------------------------------------
// CDN constant (mirrors key-results-grid.ts:9 verbatim — MUST NOT use this._prefix)
// ---------------------------------------------------------------------------

const CDN_BASE_URL = 'https://moths.pnwinsects.org';

// ---------------------------------------------------------------------------
// Pure helpers — exported for testability (CIMG-03)
// ---------------------------------------------------------------------------

/**
 * Construct a host-absolute CDN URL for a character illustration.
 * Single home for the CDN base URL, encodeURIComponent, and the pathPrefix-guard
 * (RESEARCH Pitfall 1: MUST NOT be wrapped in this._prefix — that would yield
 * /pnwmoths/https://... and 404 on GitHub Pages).
 *
 * @param image_filename - bare .webp filename (e.g. 'Black Forewing.webp')
 * @returns host-absolute CDN URL (e.g. 'https://moths.pnwinsects.org/key-images/Black%20Forewing.webp')
 */
export function characterImageSrc(image_filename: string): string {
  return `${CDN_BASE_URL}/key-images/${encodeURIComponent(image_filename)}`;
}

/**
 * Derive the <img alt> text for a character illustration.
 * Returns curator alt_text when non-blank, else the state name verbatim.
 * Never returns an empty string (UI-SPEC Copywriting / D-06).
 *
 * @param state - the character state label (e.g. 'Black')
 * @param alt_text - curator-provided alt text from data/key-character-images.csv (may be null/blank)
 * @returns non-empty alt string
 */
export function helpImageAlt(state: string, alt_text: string | null): string {
  return alt_text && alt_text.trim() ? alt_text : state;
}

// ---------------------------------------------------------------------------
// Pure helper — exported for testability
// ---------------------------------------------------------------------------

/**
 * Group a flat Character[] into CategoryMap (category → question → Character[]).
 * Insertion order is preserved — categories and questions appear in the order
 * they first appear in the input array.
 */
export function buildCategoryMap(characters: Character[]): CategoryMap {
  const catMap = new Map<string, Map<string, Character[]>>();
  for (const char of characters) {
    if (!catMap.has(char.category)) catMap.set(char.category, new Map());
    const qMap = catMap.get(char.category)!;
    if (!qMap.has(char.question)) qMap.set(char.question, []);
    qMap.get(char.question)!.push(char);
  }
  return catMap;
}

// Categories whose answers come from the occurrence records (#397, ADR 0055). The
// curator asked for this notice as a condition of trusting sparse records (C-040).
const RECORDS_CATEGORIES = new Set(['Distribution', 'Seasonality']);
const INATURALIST_PROJECT_URL = 'https://www.inaturalist.org/projects/pnwmoths';

/** Where the page keeps its scroll position in the history entry (#482). */
const SCROLL_KEY = 'pnwmIdentifyScrollY';
/** Where it keeps which categories and questions are open, which the URL does not say. */
const OPEN_KEY = 'pnwmIdentifyOpen';

/** The open categories and questions saved in a history entry's state, if there are any. */
export function savedOpenSections(state: unknown): { categories: string[]; questions: string[] } | null {
  if (!state || typeof state !== 'object' || !(OPEN_KEY in state)) return null;
  const open: unknown = Reflect.get(state, OPEN_KEY);
  if (!open || typeof open !== 'object') return null;
  const categories: unknown = Reflect.get(open, 'categories');
  const questions: unknown = Reflect.get(open, 'questions');
  const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every(x => typeof x === 'string');
  return strings(categories) && strings(questions) ? { categories, questions } : null;
}

/** The scroll position saved in a history entry's state, if there is one. */
export function savedScrollY(state: unknown): number | null {
  if (!state || typeof state !== 'object' || !(SCROLL_KEY in state)) return null;
  const y: unknown = Reflect.get(state, SCROLL_KEY);
  return typeof y === 'number' && Number.isFinite(y) ? y : null;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

/** Exported so unit tests can construct and inspect state without the DOM. */
export class PnwmIdentify extends LitElement {
  static get properties(): PropertyDeclarations {
    return {
      'path-prefix':      { type: String },
      _categoryMap:       { attribute: false, state: true },
      _expandedCategories:{ attribute: false, state: true },
      _expandedQuestions: { attribute: false, state: true },
      _selection:         { attribute: false, state: true },
      _keyMatrix:         { attribute: false, state: true },
      _questionGroups:    { attribute: false, state: true },
      _matchedSpecies:    { attribute: false, state: true },
      _matchedCount:      { state: true },
      _linkUnmatched:     { attribute: false, state: true },
    };
  }

  declare _categoryMap: CategoryMap;
  declare _expandedCategories: Set<string>;
  /** Questions (sub-character-groups) currently expanded. Empty = all collapsed. */
  declare _expandedQuestions: Set<string>;
  /** Selection: Map<questionText, Set<characterId>> */
  declare _selection: Map<string, Set<number>>;
  declare _keyMatrix: KeyMatrix | null;
  declare _questionGroups: QuestionGroups | null;
  declare _matchedSpecies: KeySpecies[];
  declare _matchedCount: number;
  /** What the page's link named that the key does not have, as `question` or `question=state`. */
  declare _linkUnmatched: string[];
  /** _saveScroll bound to this element, as a `pagehide` listener that can be removed again. */
  declare _onPageHide: () => void;
  /** True once the reader has scrolled, pressed a key or touched the page since it loaded. */
  declare _readerMoved: boolean;
  /** The saved scroll position the page has yet to return to, while the results load. */
  declare _pendingScrollY: number | null;

  /** Light DOM — Pico CSS must reach checkboxes, fieldsets, labels (D-03, PATTERNS.md) */
  createRenderRoot(): this { return this; }

  constructor() {
    super();
    this._categoryMap = new Map();
    this._expandedCategories = new Set();
    this._expandedQuestions = new Set();
    this._selection = new Map();
    this._keyMatrix = null;
    this._questionGroups = null;
    this._matchedSpecies = [];
    this._matchedCount = 0;
    this._linkUnmatched = [];
    this._onPageHide = () => this._saveScroll();
    this._readerMoved = false;
    this._pendingScrollY = null;
  }

  /** Mirror pnwm-taxon-browser.ts line 106 */
  get _prefix(): string {
    return (this as { 'path-prefix'?: string })['path-prefix'] || '/';
  }

  async connectedCallback(): Promise<void> {
    super.connectedCallback();
    const el = document.getElementById('key-char-data');
    if (!el) return;
    const data = JSON.parse(el.textContent ?? '{}') as { characters: Character[] };
    this._categoryMap = buildCategoryMap(data.characters);
    // Build question groups from the inlined data so contingent-reveal visibility
    // (isQuestionVisible) is resolvable immediately — before the async matrix
    // fetch below resolves. Reassigned to the matrix's groups on fetch success
    // (identical character set).
    this._questionGroups = buildQuestionGroups(data.characters);
    // The ticks live in the URL (#482, ADR 0065), so a link or a reload shows the same
    // selection. The browser cannot restore the scroll position itself: the results are
    // drawn only after the key matrix arrives, by which time it has given up. So the page
    // keeps the position in the history entry and scrolls back once they are drawn.
    this._applyLinkSelection(location.search);
    this._applySavedOpenSections(history.state);
    this._pendingScrollY = savedScrollY(history.state);
    if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
    addEventListener('pagehide', this._onPageHide);
    // If the reader starts scrolling before the results arrive, leave them where they go.
    // Their input, not the scroll position, says so: the position moves on its own too.
    for (const type of ['wheel', 'touchstart', 'keydown']) {
      addEventListener(type, () => { this._readerMoved = true; }, { once: true, passive: true });
    }
    // Async: fetch full matrix (bitsets) for computeMatching
    try {
      const res = await fetch(`${this._prefix}key-matrix.json`);
      const raw: unknown = await res.json();
      validateKeyMatrix(raw);
      this._keyMatrix = raw;
      this._questionGroups = buildQuestionGroups(raw.characters);
      if (this._hasSelection()) this._dispatchFilterChange();
    } catch (err) {
      // soft degradation: grid stays in "prompt" state; panel still interactive
      console.error('[pnwm-identify] matrix fetch failed:', err);
    }
    await this._restoreScroll();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    removeEventListener('pagehide', this._onPageHide);
  }

  // ---------------------------------------------------------------------------
  // The selection in the URL (#482, ADR 0065)
  // ---------------------------------------------------------------------------

  /**
   * Tick what a link names, and open the categories and questions that hold those ticks.
   * A tick on a question that appears only after another answer is dropped without
   * that answer, as it is when the reader unticks the answer on the page.
   */
  _applyLinkSelection(search: string): void {
    if (!this._questionGroups) return;
    const groups = this._questionGroups;
    const { selection, unmatched } = searchToSelection(search, groups);
    this._selection = pruneHiddenSelections(selection, groups);
    this._linkUnmatched = unmatched;
    const questions = [...this._selection.keys()];
    this._expandedQuestions = new Set(questions);
    this._expandedCategories = new Set(questions.flatMap(q => groups.get(q)?.[0]?.category ?? []));
  }

  /**
   * Open exactly the categories and questions this history entry saved as open, so the
   * page has the height it had when the reader left and the saved scroll position means
   * the same place; a section the reader closed stays closed even if it holds a tick.
   * A shared link has no saved entry, and keeps the sections its ticks opened.
   */
  _applySavedOpenSections(state: unknown): void {
    const open = savedOpenSections(state);
    if (!open) return;
    this._expandedCategories = new Set(open.categories);
    this._expandedQuestions = new Set(open.questions);
  }

  /** Put the selection in the page's URL, replacing the history entry rather than adding one. */
  _writeSelectionToUrl(): void {
    this._linkUnmatched = [];
    if (typeof history === 'undefined' || !this._questionGroups) return;
    const search = selectionToSearch(this._selection, this._questionGroups);
    history.replaceState(history.state, '', `${location.pathname}${search}${location.hash}`);
  }

  /**
   * Keep the scroll position, and which sections are open, in the history entry, for when
   * Back loads the page again.
   */
  _saveScroll(): void {
    const state: unknown = history.state;
    // Left before the results arrived, and before the reader moved: the page has not
    // returned to its saved position yet, so keep that rather than where it sits now.
    const y = this._pendingScrollY !== null && !this._readerMoved ? this._pendingScrollY : scrollY;
    history.replaceState({
      ...(state && typeof state === 'object' ? state : {}),
      [SCROLL_KEY]: y,
      [OPEN_KEY]: { categories: [...this._expandedCategories], questions: [...this._expandedQuestions] },
    }, '');
  }

  /**
   * Once the results are drawn, return to the scroll position this history entry saved,
   * unless the reader has started moving about the page in the meantime.
   */
  async _restoreScroll(): Promise<void> {
    const y = this._pendingScrollY;
    if (y === null) return;
    await this.updateComplete;
    await this.querySelector<KeyResultsGrid>('key-results-grid')?.updateComplete;
    if (!this._readerMoved) scrollTo(0, y);
    this._pendingScrollY = null;
  }

  // ---------------------------------------------------------------------------
  // State mutators — always replace with new collection (new-Set/new-Map reactivity)
  // ---------------------------------------------------------------------------

  _toggleCategory(name: string): void {
    if (this._expandedCategories.has(name)) {
      this._expandedCategories = new Set([...this._expandedCategories].filter(n => n !== name));
    } else {
      this._expandedCategories = new Set([...this._expandedCategories, name]);
    }
  }

  _toggleQuestion(question: string): void {
    if (this._expandedQuestions.has(question)) {
      this._expandedQuestions = new Set([...this._expandedQuestions].filter(q => q !== question));
    } else {
      this._expandedQuestions = new Set([...this._expandedQuestions, question]);
    }
  }

  _onCheckboxChange(question: string, charId: number, checked: boolean): void {
    const prev = this._selection.get(question) ?? new Set<number>();
    const next = new Set(prev);
    if (checked) {
      next.add(charId);
    } else {
      next.delete(charId);
    }
    const updated = new Map(this._selection).set(question, next);
    // Deselecting a parent trigger hides its dependent questions; drop any
    // orphaned child selections so they cannot silently constrain results
    // (issue #97). No-op until _questionGroups is available.
    this._selection = this._questionGroups
      ? pruneHiddenSelections(updated, this._questionGroups)
      : updated;
    this._writeSelectionToUrl();
    this._dispatchFilterChange();
  }

  _clearAll(): void {
    this._selection = new Map();
    this._matchedSpecies = [];
    this._matchedCount = 0;
    this._writeSelectionToUrl();
    this._dispatchFilterChange();
  }

  // ---------------------------------------------------------------------------
  // Selection predicates
  // ---------------------------------------------------------------------------

  _hasSelection(): boolean {
    for (const ids of this._selection.values()) {
      if (ids.size > 0) return true;
    }
    return false;
  }

  /**
   * Count how many character states are selected within a category.
   * Selection is keyed by question; count is aggregated per category (Pitfall 7).
   */
  _selectionCountForCategory(catName: string): number {
    const qMap = this._categoryMap.get(catName);
    if (!qMap) return 0;
    let count = 0;
    for (const [question, chars] of qMap) {
      const ids = this._selection.get(question);
      if (!ids) continue;
      for (const char of chars) {
        if (ids.has(char.id)) count++;
      }
    }
    return count;
  }

  /** Count how many character states are selected within a single question. */
  _selectionCountForQuestion(question: string, chars: Character[]): number {
    const ids = this._selection.get(question);
    if (!ids) return 0;
    let count = 0;
    for (const char of chars) {
      if (ids.has(char.id)) count++;
    }
    return count;
  }

  // ---------------------------------------------------------------------------
  // Event dispatch
  // ---------------------------------------------------------------------------

  _dispatchFilterChange(): void {
    if (!this._keyMatrix || !this._questionGroups) {
      // matrix not yet loaded — dispatch placeholder (Phase 41 behavior preserved)
      this.dispatchEvent(new CustomEvent<KeyFilterChangeDetail>('pnwm-key-filter-change', {
        bubbles: true,
        detail: { matchedSlugs: [], count: 0, hasSelection: this._hasSelection() },
      }));
      return;
    }
    const { matchedSlugs, count } = computeMatching(
      this._keyMatrix, this._selection, this._questionGroups
    );
    const matchedSlugSet = new Set(matchedSlugs);
    this._matchedSpecies = this._keyMatrix.species.filter(s => matchedSlugSet.has(s.slug));
    this._matchedCount = count;
    this.dispatchEvent(new CustomEvent<KeyFilterChangeDetail>('pnwm-key-filter-change', {
      bubbles: true,
      detail: { matchedSlugs, count, hasSelection: this._hasSelection() },
    }));
  }

  // ---------------------------------------------------------------------------
  // Render helpers
  // ---------------------------------------------------------------------------

  _renderQuestion(question: string, chars: Character[]): TemplateResult {
    const expanded = this._expandedQuestions.has(question);
    const selCount = this._selectionCountForQuestion(question, chars);
    return html`
      <fieldset class="pnwm-kfp-question">
        <legend>
          <button
            type="button"
            aria-expanded="${expanded}"
            @click=${() => this._toggleQuestion(question)}
          >${question}${selCount > 0 ? html` <span class="pnwm-kfp-badge">(${selCount})</span>` : ''}</button>
        </legend>
        <div ?hidden=${!expanded}>
        ${chars.map(char => {
          const selected = this._selection.get(question)?.has(char.id) ?? false;
          const img = char.image_filename;
          return html`<label>
            <input
              type="checkbox"
              .checked=${selected}
              @change=${(e: Event) => this._onCheckboxChange(question, char.id, (e.target as HTMLInputElement).checked)}
            >
            ${char.state}
          </label>
          ${img ? html`<details class="pnwm-kfp-help">
            <summary>ⓘ illustration</summary>
            <a
              class="pnwm-kfp-help-zoom"
              href="${characterImageSrc(img)}"
              target="_blank"
              rel="noopener noreferrer"
              aria-label="View full-size illustration of ${char.state}"
            >
              <img
                src="${characterImageSrc(img)}"
                alt="${helpImageAlt(char.state, char.alt_text)}"
                loading="lazy"
                decoding="async"
              >
              <span class="pnwm-kfp-help-zoom-hint">View full size ↗</span>
            </a>
          </details>` : ''}`;
        })}
        </div>
      </fieldset>`;
  }

  _renderCategory(catName: string, questions: Map<string, Character[]>): TemplateResult {
    const expanded = this._expandedCategories.has(catName);
    const selCount = this._selectionCountForCategory(catName);
    const fromRecords = RECORDS_CATEGORIES.has(catName);
    return html`
      <div class="pnwm-kfp-category">
        <h2>
          <button
            type="button"
            aria-expanded="${expanded}"
            @click=${() => this._toggleCategory(catName)}
          >${catName}${selCount > 0 ? html` <span class="pnwm-kfp-badge">(${selCount})</span>` : ''}
          </button>
        </h2>
        <div ?hidden=${!expanded}>
          ${fromRecords ? html`<p class="pnwm-kfp-note">
            These answers come from the records on this site, so they change as records are added.
            For a species with few records, picking a place or month can drop it from your results
            even where it does fly. If you find a moth outside its recorded range or season, please
            add it to the <a href=${INATURALIST_PROJECT_URL}>PNW Moths project on iNaturalist</a>.
          </p>` : ''}
          ${[...questions.entries()]
            .filter(([q]) => !this._questionGroups
              || isQuestionVisible(q, this._selection, this._questionGroups))
            .map(([q, chars]) => this._renderQuestion(q, chars))}
        </div>
      </div>`;
  }

  render(): TemplateResult {
    return html`
      <div class="pnwm-identify-layout">
        <aside class="pnwm-identify-panel">
          ${this._linkUnmatched.length > 0 ? html`
            <p class="pnwm-kfp-note" role="status">
              This link names characters the key doesn't have, so they aren't ticked:
              ${this._linkUnmatched.join(', ')}.
            </p>` : ''}
          ${this._hasSelection() ? html`
            <div class="pnwm-kfp-sticky">
              <button type="button" @click=${() => this._clearAll()}>Clear all</button>
            </div>` : ''}
          ${[...this._categoryMap.entries()].map(([catName, questions]) =>
            this._renderCategory(catName, questions)
          )}
        </aside>
        <div class="pnwm-identify-grid-area">
          <key-results-grid
            .matchedSpecies=${this._matchedSpecies}
            .hasSelection=${this._hasSelection()}
            .matchedCount=${this._matchedCount}
            .totalCount=${this._keyMatrix?.meta.matchedSpecies ?? 1190}
            .pathPrefix=${this._prefix}
            @pnwm-key-clear-all=${() => this._clearAll()}
          ></key-results-grid>
        </div>
      </div>`;
  }
}

customElements.define('pnwm-identify', PnwmIdentify);
