import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { searchStatus, nextOptionIndex, optionsHtml, listMaxHeight, scrollToTopOfVisible, initSiteSearch } from './site-search.ts';

test('searchStatus: no results', () => {
  assert.equal(searchStatus('xyz', 0, 0), 'No results found.');
});

test('searchStatus: singular and plural when everything is shown', () => {
  assert.equal(searchStatus('drepana', 1, 1), '1 result for drepana.');
  assert.equal(searchStatus('drepana', 3, 3), '3 results for drepana.');
});

test('searchStatus: names the cap when the query matched more than is shown', () => {
  assert.equal(searchStatus('xestia', 8, 42), 'Showing 8 of 42 results for xestia.');
});

test('nextOptionIndex: ArrowDown starts at the first option and wraps from the last', () => {
  assert.equal(nextOptionIndex(-1, 3, 'ArrowDown'), 0);
  assert.equal(nextOptionIndex(0, 3, 'ArrowDown'), 1);
  assert.equal(nextOptionIndex(2, 3, 'ArrowDown'), 0);
});

test('nextOptionIndex: ArrowUp starts at the last option and wraps from the first', () => {
  assert.equal(nextOptionIndex(-1, 3, 'ArrowUp'), 2);
  assert.equal(nextOptionIndex(1, 3, 'ArrowUp'), 0);
  assert.equal(nextOptionIndex(0, 3, 'ArrowUp'), 2);
});

test('nextOptionIndex: nothing to highlight in an empty list', () => {
  assert.equal(nextOptionIndex(-1, 0, 'ArrowDown'), -1);
});

test('optionsHtml: each result is an option outside the Tab order, named by its title', () => {
  const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  const html = optionsHtml(
    [{ url: '/species/a-b/', excerpt: 'a <mark>moth</mark>', meta: { title: 'A & B' } }],
    escape,
  );
  assert.match(html, /role="option" id="site-search-option-0"/);
  assert.match(html, /aria-selected="false" tabindex="-1" href="\/species\/a-b\/"/);
  assert.match(html, /aria-labelledby="site-search-option-0-title" aria-describedby="site-search-option-0-excerpt"/);
  assert.match(html, />A &amp; B</, 'the title is escaped');
  assert.match(html, /a <mark>moth<\/mark>/, "Pagefind's excerpt markup is kept");
});

test('listMaxHeight: the room between the search box and the bottom of the visible area', () => {
  // A Galaxy S22 with its keyboard up shows 355px; the box sits 8px down and is 40px tall.
  assert.equal(listMaxHeight(48, 355), 307);
  assert.equal(listMaxHeight(48.4, 355), 306);
});

test('listMaxHeight: nothing when the box is at or below the bottom of the visible area', () => {
  assert.equal(listMaxHeight(355, 355), 0);
  assert.equal(listMaxHeight(500, 355), 0);
});

test('listMaxHeight: never taller than the visible area when the box is above it', () => {
  assert.equal(listMaxHeight(-200, 355), 355);
});

test('scrollToTopOfVisible: how far to scroll to leave a small gap above the box', () => {
  assert.equal(scrollToTopOfVisible(436, 0), 428);
  assert.equal(scrollToTopOfVisible(8, 0), 0);
  assert.equal(scrollToTopOfVisible(-100, 0), -108);
  // With the keyboard up, the visible area can begin below the top of the layout window.
  assert.equal(scrollToTopOfVisible(436, 200), 228);
});

/** Just enough of an element for initSiteSearch: listeners, a few properties and focus. */
class FakeElement extends EventTarget {
  value = '';
  hidden = false;
  innerHTML = '';
  textContent = '';
  style = { maxHeight: '' };
  dataset: Record<string, string> = {};
  #focus: (el: FakeElement) => void;
  constructor(focus: (el: FakeElement) => void) {
    super();
    this.#focus = focus;
  }
  focus() { this.#focus(this); }
  blur() {}
  setAttribute() {}
  removeAttribute() {}
  querySelectorAll() { return []; }
  getBoundingClientRect() { return { top: 0, bottom: 0 }; }
}

/** A stand-in Pagefind, loaded the way the real one is: by importing a URL. */
const PAGEFIND_STUB = 'data:text/javascript,' + encodeURIComponent(
  'export const options = async () => {}; export const search = q => globalThis.fakePagefindSearch(q);',
);

/** Lets promise continuations run. setImmediate is not one of the mocked timers. */
const settle = () => new Promise(resolve => setImmediate(resolve));

/** initSiteSearch on a fake page, with each search held until the test finishes it. */
async function startSearch(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let focused: FakeElement | undefined;
  const moveFocus = (to: FakeElement) => {
    const from = focused;
    if (from === to) return;
    focused = to;
    from?.dispatchEvent(new Event('blur'));
    to.dispatchEvent(new Event('focus'));
  };
  const element = () => new FakeElement(moveFocus);
  const container = element();
  container.dataset['pagefindUrl'] = PAGEFIND_STUB;
  const input = element();
  const results = element();
  results.hidden = true;
  const elements: Record<string, FakeElement> = {
    '#site-search': container,
    '.site-search-input': input,
    '#site-search-results': results,
    '#site-search-listbox': element(),
  };
  const searches = new Map<string, () => void>();
  const globals = {
    document: {
      get activeElement() { return focused; },
      querySelector: (selector: string) => elements[selector] ?? null,
      createElement: element,
      addEventListener() {},
    },
    window: { matchMedia: () => Object.assign(new EventTarget(), { matches: false }), addEventListener() {} },
    fakePagefindSearch: (query: string) =>
      new Promise(resolve => searches.set(query, () => resolve({ results: [] }))),
  };
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, { value, configurable: true });
  }
  t.after(() => {
    for (const name of Object.keys(globals)) Reflect.deleteProperty(globalThis, name);
  });
  await initSiteSearch();
  input.focus();
  return {
    type(value: string) {
      input.value = value;
      input.dispatchEvent(new Event('input'));
    },
    /** Sends a keydown to the input and returns the event, to see what the handler did. */
    press(init: { key: string; isComposing?: boolean; keyCode?: number }) {
      const event = Object.assign(new Event('keydown', { cancelable: true }), init);
      input.dispatchEvent(event);
      return event;
    },
    /** Moves focus to another part of the page, and back to the input. */
    leaveAndReturn() {
      element().focus();
      input.focus();
    },
    /** Lets the 200ms wait after a keystroke run out. */
    pause: () => t.mock.timers.tick(200),
    async finish(query: string) {
      const resolve = searches.get(query);
      assert.ok(resolve, `no search for ${query} is waiting`);
      resolve();
      await settle();
    },
    inInput: () => focused === input,
    onResults: () => focused === results,
  };
}

test('Enter before the results arrive moves focus to them once they are in', async t => {
  const page = await startSearch(t);
  page.type('luna');
  page.press({ key: 'Enter' }); // before the debounce timer has fired
  assert.ok(page.inInput(), 'focus waits for the results');
  await page.finish('luna');
  assert.ok(page.onResults());
});

test('an older search finishing does not take focus from a reader who typed on after Enter', async t => {
  const page = await startSearch(t);
  page.type('lun');
  page.press({ key: 'Enter' });
  page.type('luna');
  page.pause();
  await page.finish('luna'); // the newer query's results arrive first
  await page.finish('lun');
  assert.ok(page.inInput());
});

const interruptions: [string, (page: Awaited<ReturnType<typeof startSearch>>) => void][] = [
  ['tabbed away and back', page => { page.press({ key: 'Tab' }); page.leaveAndReturn(); }],
  ['pressed Escape', page => { page.press({ key: 'Escape' }); }],
  ['left the input and returned', page => { page.leaveAndReturn(); }],
];
for (const [what, interrupt] of interruptions) {
  test(`an Enter still waiting for its search is dropped once the reader has ${what}`, async t => {
    const page = await startSearch(t);
    page.type('luna');
    page.press({ key: 'Enter' });
    interrupt(page);
    await page.finish('luna');
    assert.ok(page.inInput());
  });
}

test('a key pressed while an input method is composing is left alone', async t => {
  const page = await startSearch(t);
  page.type('luna');
  page.pause();
  await page.finish('luna');
  for (const init of [{ key: 'Enter', isComposing: true }, { key: 'Enter', keyCode: 229 }]) {
    const event = page.press(init);
    await settle();
    assert.equal(event.defaultPrevented, false);
    assert.ok(page.inInput());
  }
});
