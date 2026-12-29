import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { popoverLeft } from './popover-position.ts';

describe('popoverLeft', () => {
  test('starts at the term when the popover fits there', () => {
    assert.equal(popoverLeft(40, 260, 360), 40);
  });

  test('moves left for a term near the end of a line', () => {
    assert.equal(popoverLeft(300, 260, 360), 92);
  });

  test('keeps the margin for a term at or beyond the left edge', () => {
    assert.equal(popoverLeft(0, 260, 360), 8);
    assert.equal(popoverLeft(-20, 260, 360), 8);
  });

  test('starts at the left margin when the popover is as wide as the viewport', () => {
    assert.equal(popoverLeft(100, 360, 360), 8);
  });
});
