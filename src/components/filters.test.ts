import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { filterRecords } from './parquet-cache.ts';
import './pnwm-filter-bar.ts';
import type { OccurrenceRecord, FilterChangeDetail } from '../types/index.ts';

describe('filterRecords edge cases', () => {
  const records = [
    { state: 'WA', record_type: 'specimen', year: 2010 },
    { state: 'OR', record_type: 'photograph', year: 2005 },
    { state: 'WA', record_type: 'photograph', year: 2015 },
    { state: 'BC', record_type: 'specimen', year: 1999 },
    { state: 'WA', record_type: 'specimen', year: 2025 },
    { state: 'OR', record_type: 'specimen', year: null },
    { state: 'WA', record_type: 'literature', year: undefined },
  ] as unknown as OccurrenceRecord[];

  it('applies combined filters (state + recordType + year range simultaneously)', () => {
    const result = filterRecords(records, {
      state: 'WA',
      recordType: 'specimen',
      yearMin: 2000,
      yearMax: 2020,
    });
    assert.equal(result.length, 1);
    const [first] = result;
    assert.equal(first?.year, 2010);
  });

  // A record with no year cannot be shown to lie inside a range, so any year limit
  // hides it. Which slider positions send a limit is tested with the filter bar below.
  for (const [name, limits] of [
    ['a lower year limit', { yearMin: 2000 }],
    ['an upper year limit', { yearMax: 2020 }],
  ] as const) {
    it(`hides records with a null or undefined year under ${name}`, () => {
      const result = filterRecords(records, limits);
      assert.ok(result.length > 0);
      assert.ok(result.every(r => r.year != null));
    });
  }

  it('state + recordType combined, no year filter', () => {
    const result = filterRecords(records, { state: 'OR', recordType: 'photograph' });
    assert.equal(result.length, 1);
    const [first] = result;
    assert.equal(first?.year, 2005);
  });

  it('recordType "all" returns records of any type', () => {
    const result = filterRecords(records, { recordType: 'all' });
    assert.equal(result.length, records.length);
  });

  it('yearMin only filter', () => {
    const result = filterRecords(records, { yearMin: 2010 });
    assert.deepEqual(result.map(r => r.year), [2010, 2015, 2025]);
  });

  it('yearMax only filter', () => {
    const result = filterRecords(records, { yearMax: 2010 });
    assert.deepEqual(result.map(r => r.year), [2010, 2005, 1999]);
  });
});

describe('filterRecords — geo and elevation dimensions', () => {
  const geoRecords = [
    { county: 'King',    collection: 'UW',  elevation_ft: 100  },
    { county: 'Pierce',  collection: 'PSU', elevation_ft: 500  },
    { county: 'King',    collection: 'UW',  elevation_ft: 2000 },
    { county: null,      collection: null,  elevation_ft: null },
    { county: 'Whatcom', collection: 'UW',  elevation_ft: 5000 },
  ] as unknown as OccurrenceRecord[];

  it('filters by county', () => {
    const result = filterRecords(geoRecords, { county: 'King' });
    assert.equal(result.length, 2);
  });

  it('county "all" returns all records', () => {
    const result = filterRecords(geoRecords, { county: 'all' });
    assert.equal(result.length, geoRecords.length);
  });

  it('null county record included when county is "all"', () => {
    const result = filterRecords(geoRecords, { county: 'all' });
    assert.ok(result.some(r => r.county === null));
  });

  it('filters by collection', () => {
    const result = filterRecords(geoRecords, { collection: 'UW' });
    assert.equal(result.length, 3);
  });

  it('collection "all" returns all records', () => {
    const result = filterRecords(geoRecords, { collection: 'all' });
    assert.equal(result.length, geoRecords.length);
  });

  it('filters by elevationMin, hiding records with no elevation', () => {
    const result = filterRecords(geoRecords, { elevationMin: 500 });
    assert.deepEqual(result.map(r => r.elevation_ft), [500, 2000, 5000]);
  });

  it('filters by elevationMax, hiding records with no elevation', () => {
    const result = filterRecords(geoRecords, { elevationMax: 1000 });
    assert.deepEqual(result.map(r => r.elevation_ft), [100, 500]);
  });

  it('elevation range excludes out-of-range', () => {
    const result = filterRecords(geoRecords, { elevationMin: 200, elevationMax: 3000 });
    // 500 and 2000 pass; 100, 5000 and the record with no elevation are excluded
    assert.equal(result.length, 2);
    assert.ok(result.every(r => r.elevation_ft != null && r.elevation_ft >= 200 && r.elevation_ft <= 3000));
  });

  it('combined county + collection + elevation', () => {
    const result = filterRecords(geoRecords, {
      county: 'King', collection: 'UW', elevationMax: 500,
    });
    assert.equal(result.length, 1);
    const [first] = result;
    assert.equal(first?.elevation_ft, 100);
  });
});

describe('filterRecords — compound state:county keys (ISSUE-133)', () => {
  // Same-named county in two different states — the exact scenario the bug allowed
  // to silently aggregate: selecting "Lincoln" used to return both states' records.
  const crossStateRecords = [
    { county: 'Lincoln', state: 'WA', collection: 'UW' },
    { county: 'Lincoln', state: 'MT', collection: 'UM' },
    { county: 'Lincoln', state: 'OR', collection: 'OSU' },
    { county: 'Whatcom', state: 'WA', collection: 'UW' },
  ] as unknown as OccurrenceRecord[];

  it('a bare county name still matches every state (back-compat / unambiguous case)', () => {
    const result = filterRecords(crossStateRecords, { county: 'Lincoln' });
    assert.equal(result.length, 3);
    assert.ok(result.every(r => r.county === 'Lincoln'));
  });

  it('a compound state:county key matches only that state\'s records', () => {
    const result = filterRecords(crossStateRecords, { county: 'MT:Lincoln' });
    assert.equal(result.length, 1);
    assert.equal(result[0]?.state, 'MT');
    assert.equal(result[0]?.collection, 'UM');
  });

  it('a compound key for a different state excludes the others sharing the name', () => {
    const result = filterRecords(crossStateRecords, { county: 'WA:Lincoln' });
    assert.equal(result.length, 1);
    assert.equal(result[0]?.state, 'WA');
  });

  it('a compound key does not match records with the same county in a state it does not name', () => {
    const result = filterRecords(crossStateRecords, { county: 'OR:Lincoln' });
    assert.ok(result.every(r => r.state === 'OR'));
    assert.equal(result.length, 1);
  });

  it('a compound key for an unambiguous county still works', () => {
    const result = filterRecords(crossStateRecords, { county: 'WA:Whatcom' });
    assert.equal(result.length, 1);
    assert.equal(result[0]?.county, 'Whatcom');
  });

  it('a compound key naming a state/county pair with no matching records returns empty', () => {
    const result = filterRecords(crossStateRecords, { county: 'ID:Lincoln' });
    assert.equal(result.length, 0);
  });
});

describe('the filter bar\'s year and elevation sliders', () => {
  const thisYear = new Date().getFullYear();
  // Records that lie outside the sliders' ends, or have no value to compare.
  const records = [
    { year: null, elevation_ft: 100 },
    { year: 1899, elevation_ft: 100 },
    { year: thisYear + 1, elevation_ft: 100 },
    { year: 2000, elevation_ft: null },
    { year: 2000, elevation_ft: -10 },
    { year: 2000, elevation_ft: 15200 },
  ] as unknown as OccurrenceRecord[];

  interface Bar {
    dispatchEvent(event: CustomEvent<FilterChangeDetail>): boolean;
    _onStateChange(e: unknown): void;
    _onYearMinChange(e: unknown): void;
    _onYearMaxChange(e: unknown): void;
    _onElevationMinChange(e: unknown): void;
    _onElevationMaxChange(e: unknown): void;
    _onClearFilters(e: unknown): void;
  }

  /** A filter bar, and a function that gives the records its last change leaves showing. */
  function makeBar(): { bar: Bar; shown: () => OccurrenceRecord[] } {
    const Bar = customElements.get('pnwm-filter-bar') as unknown as new () => Bar;
    const bar = new Bar();
    let detail: FilterChangeDetail | null = null;
    bar.dispatchEvent = (event) => { detail = event.detail; return true; };
    return { bar, shown: () => { assert.ok(detail); return filterRecords(records, detail); } };
  }

  const input = (value: string | number) => ({ target: { value: String(value) }, preventDefault() {} });

  it('limits nothing when a filter other than a slider changes', () => {
    const { bar, shown } = makeBar();
    bar._onStateChange(input('all'));
    assert.deepEqual(shown(), records);
  });

  it('brings every record back on "Clear filters"', () => {
    const { bar, shown } = makeBar();
    bar._onYearMinChange(input(1950));
    bar._onElevationMaxChange(input(5000));
    bar._onClearFilters(input(''));
    assert.deepEqual(shown(), records);
  });

  it('limits nothing once a moved handle is back at its end', () => {
    const { bar, shown } = makeBar();
    bar._onYearMinChange(input(1950));
    bar._onYearMinChange(input(1900));
    bar._onYearMaxChange(input(1950));
    bar._onYearMaxChange(input(thisYear));
    bar._onElevationMinChange(input(500));
    bar._onElevationMinChange(input(0));
    bar._onElevationMaxChange(input(500));
    bar._onElevationMaxChange(input(15000));
    assert.deepEqual(shown(), records);
  });

  it('keeps records before 1900 while only the upper year handle has moved', () => {
    const { bar, shown } = makeBar();
    bar._onYearMaxChange(input(1950));
    assert.deepEqual(shown().map(r => r.year), [1899]);
  });

  it('keeps records after this year while only the lower year handle has moved', () => {
    const { bar, shown } = makeBar();
    bar._onYearMinChange(input(2001));
    assert.deepEqual(shown().map(r => r.year), [thisYear + 1]);
  });

  it('keeps records below 0 ft while only the upper elevation handle has moved', () => {
    const { bar, shown } = makeBar();
    bar._onElevationMaxChange(input(0));
    assert.deepEqual(shown().map(r => r.elevation_ft), [-10]);
  });

  it('keeps records above 15,000 ft while only the lower elevation handle has moved', () => {
    const { bar, shown } = makeBar();
    bar._onElevationMinChange(input(200));
    assert.deepEqual(shown().map(r => r.elevation_ft), [15200]);
  });
});
