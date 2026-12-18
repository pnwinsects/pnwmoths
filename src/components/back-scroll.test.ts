import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { savedScroll, scrollBackTo, withScroll } from './back-scroll.ts';

describe('savedScroll', () => {
  test('reads the position this module saved', () => {
    assert.equal(savedScroll({ pnwmScrollY: 1890 }), 1890);
  });

  test('is null for a state without one, or with something that is not a position', () => {
    assert.equal(savedScroll(null), null);
    assert.equal(savedScroll('x'), null);
    assert.equal(savedScroll({}), null);
    assert.equal(savedScroll({ pnwmScrollY: '1890' }), null);
    assert.equal(savedScroll({ pnwmScrollY: Number.NaN }), null);
    assert.equal(savedScroll({ pnwmScrollY: -5 }), null);
  });
});

describe('withScroll', () => {
  test('keeps what the entry already held, such as Identify\'s own saved state', () => {
    assert.deepEqual(
      withScroll({ pnwmIdentifyScrollY: 1200, other: 1 }, 640),
      { pnwmIdentifyScrollY: 1200, other: 1, pnwmScrollY: 640 },
    );
  });

  test('starts afresh from an entry with no state', () => {
    assert.deepEqual(withScroll(null, 0), { pnwmScrollY: 0 });
  });
});

describe('scrollBackTo', () => {
  test('scrolls back when iOS Safari has shown the page at the top', () => {
    assert.equal(scrollBackTo(1890, 0), 1890);
  });

  test('leaves a page that is where it was, as every other browser keeps it', () => {
    assert.equal(scrollBackTo(1890, 1890), null);
    assert.equal(scrollBackTo(1890, 1889), null);
  });

  test('does nothing when no position was saved', () => {
    assert.equal(scrollBackTo(null, 0), null);
  });
});
