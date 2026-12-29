import { LitElement, html, type PropertyDeclarations, type TemplateResult, type PropertyValues } from 'lit';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { loadParquet, filterRecords } from './parquet-cache.ts';
import { PNW_REGION_RING } from './pnw-region.ts';
import { showTwoFingerHint } from './two-finger-hint.ts';
import type { OccurrenceRecord, FilterChangeDetail } from '../types/index.ts';

class PnwmOccurrenceMap extends LitElement {
  static get properties(): PropertyDeclarations {
    return {
      slug: { type: String },
      speciesName: { type: String, attribute: 'species-name' },
      filters: { attribute: false },
      _records: { attribute: false, state: true },
      _loading: { type: Boolean, state: true },
      _error: { attribute: false, state: true },
    };
  }

  declare slug: string;
  declare speciesName: string;
  declare filters: Partial<FilterChangeDetail> | null;
  declare _records: OccurrenceRecord[];
  declare _loading: boolean;
  declare _error: unknown;
  declare _map: L.Map | null;
  declare _markerGroup: L.FeatureGroup | null;
  declare _recordsControl: L.Control | null;
  /** Ends the listeners added to the map's container, which outlives the map. */
  declare _touchListeners: AbortController | null;

  constructor() {
    super();
    this.slug = '';
    this.speciesName = '';
    this.filters = null;
    this._records = [];
    this._loading = true;
    this._error = null;
    this._map = null;
    this._markerGroup = null;
    this._recordsControl = null;
    this._touchListeners = null;
  }

  /** Use light DOM so Leaflet can interact with the container directly */
  createRenderRoot(): this {
    return this;
  }

  async connectedCallback(): Promise<void> {
    super.connectedCallback();
    if (this.slug) {
      try {
        const records = await loadParquet(this.slug);
        this._records = records;
        this._loading = false;
      } catch (err) {
        this._error = err;
        this._loading = false;
      }
    } else {
      this._loading = false;
    }
  }

  render(): TemplateResult {
    if (this._loading) {
      return html`<div style="min-height:320px;display:flex;align-items:center;justify-content:center"><p style="color:var(--pico-muted-color)">Loading occurrence data...</p></div>`;
    }
    if (this._error) {
      return html`<div style="min-height:320px;display:flex;align-items:center;justify-content:center"><p style="color:var(--pico-del-color)">Could not load occurrence data. Try reloading the page.</p></div>`;
    }
    // role="region", not role="application": the latter tells screen readers to
    // stop intercepting keys and hand everything to the widget, which is only
    // right for something that implements its own full keyboard model. Leaflet's
    // controls are ordinary focusable buttons, so browse mode should stay on.
    // The label carries the species name (the attribute) rather than the slug,
    // plus the record count, since the markers themselves convey nothing to AT.
    const name = this.speciesName || this.slug;
    const visible = this.filters ? filterRecords(this._records, this.filters) : this._records;
    // Count what _renderMap() actually plots, not every matching record: markers
    // are skipped for records with no coordinates, so counting `visible` would
    // announce more points than the map shows.
    const plotted = visible.filter(r => r.latitude != null && r.longitude != null).length;
    return html`<div
      id="map-${this.slug}"
      style="min-height:320px"
      role="region"
      aria-label="Occurrence map for ${name}: ${plotted} record${plotted === 1 ? '' : 's'} plotted."
    ></div>`;
  }

  updated(changed: PropertyValues): void {
    if ((changed.has('_records') || changed.has('filters')) && !this._loading) {
      this._renderMap();
    }
  }

  _renderMap(): void {
    const visible = this.filters ? filterRecords(this._records, this.filters) : this._records;
    const container = this.querySelector('[id^="map-"]') as HTMLElement | null;
    if (!container) return;

    if (this._map) {
      // Clear existing layers but keep the map instance
      if (this._markerGroup) {
        this._markerGroup.clearLayers();
      }
    } else {
      this._map = L.map(container).setView([46.5, -120.5], 5);
      this._leaveOneFingerToThePage(this._map);
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '&copy; <a href="https://openstreetmap.org">OpenStreetMap</a> contributors',
        maxZoom: 19,
      }).addTo(this._map);
      // Shade outside the PNW region boundary (PNW_REGION_RING is the shared source of truth)
      L.polygon([
        [[90, -180], [90, 0], [-90, 0], [-90, -180]], // world mask
        PNW_REGION_RING, // PNW hole
      ], {
        color: '#444',
        weight: 1.5,
        fillColor: '#000',
        fillOpacity: 0.12,
        interactive: false,
      }).addTo(this._map);
      this._markerGroup = L.featureGroup().addTo(this._map);
      this._recordsControl = this._createRecordsControl();
    }

    this._markerGroup!.clearLayers();

    const markers: L.CircleMarker[] = [];
    for (const r of visible) {
      if (r.latitude != null && r.longitude != null) {
        const marker = L.circleMarker([r.latitude, r.longitude], {
          radius: 3,
          color: '#0172ad',
          fillOpacity: 0.7,
        });
        // Delegate popup rendering to <pnwm-occurrence-popup> — Lit's html template handles XSS escaping (T-03-01 mitigation preserved)
        const popupEl = document.createElement('pnwm-occurrence-popup') as HTMLElement & { record: OccurrenceRecord };
        popupEl.record = r;
        marker.bindPopup(popupEl);
        markers.push(marker);
        this._markerGroup!.addLayer(marker);
      }
    }

    const emptyMsg = container.querySelector('.pnwm-map-empty');
    if (markers.length > 0) {
      this._fitToRecords();
      this._recordsControl!.addTo(this._map!);
      emptyMsg?.remove();
    } else {
      // With no records plotted there is nothing to return to.
      this._recordsControl!.remove();
      // Show empty state
      if (!emptyMsg) {
        const msg = document.createElement('p');
        msg.className = 'pnwm-map-empty';
        // Without a z-index Leaflet's panes, and so the map tiles, are drawn over the
        // message. The background keeps it readable over them, and a drag that starts
        // on it still moves the map.
        msg.style.cssText =
          'position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);z-index:800;' +
          'width:max-content;max-width:80%;margin:0;padding:0.5rem 0.75rem;text-align:center;' +
          'border-radius:var(--pico-border-radius);background:var(--pico-background-color);' +
          'color:var(--pico-muted-color);pointer-events:none';
        msg.textContent = 'No occurrence records match the current filters.';
        container.style.position = 'relative';
        container.appendChild(msg);
      }
    }

    this._map!.invalidateSize();
  }

  _fitToRecords(): void {
    this._map!.fitBounds(this._markerGroup!.getBounds().pad(0.1), { maxZoom: 5 });
  }

  /**
   * On a touch screen one finger scrolls the page and two move and zoom the map, while a
   * mouse drags it as before (ADR 0068). A laptop can have both, so this goes by the
   * pointer in use and not by what the device can do.
   */
  _leaveOneFingerToThePage(map: L.Map): void {
    const container = map.getContainer();
    // Leaflet's stylesheet would give the browser no touch gestures here while dragging
    // is on. Two-finger gestures still reach Leaflet, which cancels their touch events.
    container.style.touchAction = 'pan-x pan-y';
    // Leaflet's one drag handler serves mouse and touch alike, so it is switched off for
    // a finger and on again for a mouse, before the handler hears of the press.
    const chooseDragging = (e: PointerEvent): void => {
      if (e.pointerType === 'mouse') map.dragging.enable();
      else map.dragging.disable();
    };
    // The container is still there if the component is taken out of the page and put back,
    // and gets a new map. A listener left from the old one would go on switching the old
    // map's dragging on, and its handler would take the mouse from the new map.
    this._touchListeners = new AbortController();
    const { signal } = this._touchListeners;
    container.addEventListener('pointerover', chooseDragging, { capture: true, signal });
    container.addEventListener('pointerdown', chooseDragging, { capture: true, signal });
    showTwoFingerHint(container, { message: 'Use two fingers to move the map', cover: () => container, signal });
  }

  /** A button under the zoom buttons that shows all the plotted records again. */
  _createRecordsControl(): L.Control {
    const control = new L.Control({ position: 'topleft' });
    control.onAdd = () => {
      const bar = L.DomUtil.create('div', 'leaflet-bar pnwm-map-records-control');
      const button = L.DomUtil.create('a', '', bar);
      button.href = '#';
      button.title = 'Return to all records';
      button.setAttribute('role', 'button');
      button.setAttribute('aria-label', 'Return to all records');
      button.innerHTML =
        '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="2">' +
        '<path d="M2 6V2h4M12 2h4v4M16 12v4h-4M6 16H2v-4"/><circle cx="9" cy="9" r="2" fill="currentColor"/></svg>';
      L.DomEvent.disableClickPropagation(bar);
      L.DomEvent.on(button, 'click', (e) => {
        L.DomEvent.preventDefault(e);
        this._fitToRecords();
      });
      // A link answers Enter but not Space, and a button must answer both.
      L.DomEvent.on(button, 'keydown', (e) => {
        if ((e as KeyboardEvent).key !== ' ') return;
        L.DomEvent.preventDefault(e); // or Space would scroll the page
        this._fitToRecords();
      });
      return bar;
    };
    return control;
  }

  disconnectedCallback(): void {
    this._touchListeners?.abort();
    if (this._map) {
      this._map.remove();
      this._map = null;
    }
    super.disconnectedCallback();
  }
}

customElements.define('pnwm-occurrence-map', PnwmOccurrenceMap);
