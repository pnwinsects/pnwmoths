import { test } from 'node:test';
import assert from 'node:assert/strict';
import { oneFingerDrag } from './two-finger-hint.ts';

const finger = (clientX: number, clientY: number) => ({ clientX, clientY });

test('a finger that travels is dragging; one that barely moves is tapping', () => {
  const drag = oneFingerDrag();
  drag.start([finger(100, 100)]);
  assert.equal(drag.move([finger(103, 104)]), false);
  assert.equal(drag.move([finger(100, 110)]), true);
});

test('a gesture with a second finger is never a one-finger drag', () => {
  const drag = oneFingerDrag();
  drag.start([finger(100, 100)]);
  drag.start([finger(100, 100), finger(200, 200)]);
  assert.equal(drag.move([finger(150, 150), finger(250, 250)]), false);
  // One finger lifts and the other carries on.
  assert.equal(drag.move([finger(180, 180)]), false);
});

test('the next gesture starts afresh', () => {
  const drag = oneFingerDrag();
  drag.start([finger(100, 100), finger(200, 200)]);
  drag.start([finger(10, 10)]);
  assert.equal(drag.move([finger(10, 40)]), true);
});
