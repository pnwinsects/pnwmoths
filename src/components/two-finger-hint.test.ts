import { test, type TestContext } from 'node:test';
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

/** A hint on a surface that can be sent touches, with stand-ins for the little DOM it uses. */
function hintOnSurface(t: TestContext, signal?: AbortSignal) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const hints: { style: { opacity?: string }; dataset: Record<string, string>; removed: boolean }[] = [];
  const createElement = () => {
    const element = {
      style: {}, dataset: {}, removed: false, offsetWidth: 0,
      setAttribute() {},
      remove() { element.removed = true; },
    };
    hints.push(element);
    return element;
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
  const fire = (type: string, ...touches: ReturnType<typeof finger>[]) =>
    surface.dispatchEvent(Object.assign(new Event(type), { touches }));
  const hint = showTwoFingerHint(surface, { message: 'm', cover: () => cover, signal });
  const swipe = () => {
    fire('touchstart', finger(0, 0));
    fire('touchmove', finger(0, 50));
  };
  return { hint, hints, fire, swipe };
}

test('hide() takes the hint off the screen, and the next drag shows it again', (t) => {
  const { hint, hints, swipe } = hintOnSurface(t);
  swipe();
  assert.equal(hints[0]!.style.opacity, '1');
  hint.hide();
  assert.equal(hints[0]!.style.opacity, '0');
  assert.equal('shown' in hints[0]!.dataset, false);
  swipe();
  assert.equal(hints[0]!.style.opacity, '1');
});

test('aborting the signal removes the hint and stops listening', (t) => {
  const controller = new AbortController();
  const { hints, fire, swipe } = hintOnSurface(t, controller.signal);
  swipe();
  assert.equal(hints[0]!.style.opacity, '1');
  controller.abort();
  assert.equal(hints[0]!.removed, true);
  // The timer that would have hidden the hint is cleared with it.
  hints[0]!.style.opacity = 'untouched';
  t.mock.timers.tick(10_000);
  assert.equal(hints[0]!.style.opacity, 'untouched');
  // A listener left behind would reuse the removed hint, so look for changes to it: a
  // drag shows it if `touchmove` is still heard, and a second finger hides it if
  // `touchstart` is.
  swipe();
  assert.equal(hints[0]!.style.opacity, 'untouched');
  fire('touchstart', finger(0, 0), finger(9, 9));
  assert.equal(hints[0]!.style.opacity, 'untouched');
});
