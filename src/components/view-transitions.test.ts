// Unit tests for withViewTransition (view-transitions.ts): when a change runs as a view
// transition, the order of the hooks around it, and a second change that cuts off the first.
// The browser's document, matchMedia and ViewTransition are stood in for: Node has none.
// The naming of cards and rows needs a real page, so `npm run smoke:browser` checks it.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { canTransition, destinationUrl, withViewTransition } from './view-transitions.ts';

interface FakeTransition {
  skipped: boolean;
  finish: () => void;
}

/** What the stand-in browser saw, in order. */
let events: string[];
let transitions: FakeTransition[];

function install(opts: { api: boolean; reduce: boolean }): void {
  const startViewTransition = (update: () => Promise<void>) => {
    events.push('start');
    let finish!: () => void;
    const finished = new Promise<void>((resolve) => { finish = resolve; });
    const t: FakeTransition = { skipped: false, finish };
    transitions.push(t);
    void update();
    return {
      finished,
      ready: Promise.resolve(),
      skipTransition: () => { t.skipped = true; events.push('skip'); finish(); },
    };
  };
  Object.defineProperty(globalThis, 'document', {
    value: opts.api ? { startViewTransition } : {},
    configurable: true,
  });
  Object.defineProperty(globalThis, 'matchMedia', {
    value: () => ({ matches: opts.reduce }),
    configurable: true,
  });
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

beforeEach(() => {
  events = [];
  transitions = [];
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, 'document');
  Reflect.deleteProperty(globalThis, 'matchMedia');
});

describe('canTransition', () => {
  test('is false with no document at all (Node, and the component tests)', () => {
    assert.equal(canTransition(), false);
  });

  test('is false in a browser without view transitions', () => {
    install({ api: false, reduce: false });
    assert.equal(canTransition(), false);
  });

  test('is false when the reader asks for reduced motion', () => {
    install({ api: true, reduce: true });
    assert.equal(canTransition(), false);
  });

  test('is true otherwise', () => {
    install({ api: true, reduce: false });
    assert.equal(canTransition(), true);
  });
});

describe('withViewTransition', () => {
  test('without transitions, runs the change at once and neither hook', () => {
    install({ api: false, reduce: false });
    withViewTransition(async (animating) => { events.push(animating ? 'update (animating)' : 'update'); }, {
      before: () => events.push('before'),
      after: () => events.push('after'),
    });
    // At once: the change is visible before withViewTransition returns, which the
    // component tests rely on when they read state straight after a click handler.
    assert.deepEqual(events, ['update']);
  });

  test('under reduced motion, runs the change at once and neither hook', () => {
    install({ api: true, reduce: true });
    withViewTransition(async (animating) => { events.push(animating ? 'update (animating)' : 'update'); }, {
      before: () => events.push('before'),
      after: () => events.push('after'),
    });
    assert.deepEqual(events, ['update']);
  });

  test('names before the browser takes its first picture, and clears once the animation ends', async () => {
    install({ api: true, reduce: false });
    withViewTransition(async (animating) => { events.push(animating ? 'update (animating)' : 'update'); }, {
      before: () => events.push('before'),
      after: () => events.push('after'),
    });
    assert.deepEqual(events, ['before', 'start', 'update (animating)']);
    transitions[0]!.finish();
    await settle();
    assert.deepEqual(events, ['before', 'start', 'update (animating)', 'after']);
  });

  test('a second change cuts the first short and leaves the clearing to itself', async () => {
    install({ api: true, reduce: false });
    withViewTransition(async () => { events.push('update 1'); }, {
      before: () => events.push('before 1'),
      after: () => events.push('after 1'),
    });
    withViewTransition(async () => { events.push('update 2'); }, {
      before: () => events.push('before 2'),
      after: () => events.push('after 2'),
    });
    await settle();
    assert.equal(transitions[0]!.skipped, true);
    // The first transition's `after` would take away the names the second just gave.
    assert.equal(events.includes('after 1'), false);
    transitions[1]!.finish();
    await settle();
    assert.deepEqual(events, ['before 1', 'start', 'update 1', 'skip', 'before 2', 'start', 'update 2', 'after 2']);
  });
});

describe('destinationUrl', () => {
  test('reads where the navigation goes', () => {
    assert.equal(destinationUrl({ entry: { url: 'https://example.org/species/x/' } }), 'https://example.org/species/x/');
  });

  test('is null when Chrome gives an activation with no entry, which the DOM types say it never does', () => {
    assert.equal(destinationUrl({ entry: null }), null);
  });

  test('is null with no activation, or an entry with no URL', () => {
    assert.equal(destinationUrl(null), null);
    assert.equal(destinationUrl(undefined), null);
    assert.equal(destinationUrl({ entry: { url: null } }), null);
  });
});
