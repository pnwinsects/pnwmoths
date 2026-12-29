import { test } from 'node:test';
import assert from 'node:assert/strict';
import { oneFingerDrag, showTwoFingerHint } from './two-finger-hint.ts';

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

test('aborting the signal removes the hint and stops listening', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  // Only what the hint touches, since there is no DOM here.
  const hints: { style: { opacity?: string }; dataset: Record<string, string>; removed: boolean }[] = [];
  const createElement = () => {
    const hint = {
      style: {}, dataset: {}, removed: false, offsetWidth: 0,
      setAttribute() {},
      remove() { hint.removed = true; },
    };
    hints.push(hint);
    return hint;
  };
  Object.assign(globalThis, {
    document: { createElement },
    window: { matchMedia: () => ({ matches: false }) },
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'document');
    Reflect.deleteProperty(globalThis, 'window');
  });

  const surface = new EventTarget() as HTMLElement;
  const cover = { appendChild() {} } as object as HTMLElement;
  const fire = (type: string, y: number) =>
    surface.dispatchEvent(Object.assign(new Event(type), { touches: [finger(0, y)] }));
  const controller = new AbortController();
  showTwoFingerHint(surface, { message: 'm', cover: () => cover, signal: controller.signal });

  fire('touchstart', 0);
  fire('touchmove', 50);
  assert.equal(hints[0]!.style.opacity, '1');
  controller.abort();
  assert.equal(hints[0]!.removed, true);
  // The timer that would have hidden the hint is cleared with it.
  hints[0]!.style.opacity = 'untouched';
  t.mock.timers.tick(10_000);
  assert.equal(hints[0]!.style.opacity, 'untouched');
  fire('touchstart', 0);
  fire('touchmove', 50);
  assert.equal(hints.length, 1);
});
