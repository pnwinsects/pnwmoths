import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildQuestionGroups, type Selection } from './key-filter.ts';
import { keyUrlName, keyUrlNameProblems, searchToSelection, selectionToSearch } from './key-url.ts';
import type { Character } from '../types/schemas.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

function char(id: number, question: string, state: string): Character {
  return { id, category: 'Test', subcategory: null, question, state, image_filename: null, alt_text: null };
}

const groups = buildQuestionGroups([
  char(0, 'In which State/Province was the moth found?', 'Washington'),
  char(1, 'In which State/Province was the moth found?', 'Idaho'),
  char(2, 'In which month was the moth found?', 'June'),
  char(3, 'In which month was the moth found?', 'July'),
  char(4, 'Approximate size (forewing length)', 'Small (4mm to 11mm)'),
]);

describe('keyUrlName', () => {
  test('lower-cases and turns every run of other characters into one hyphen', () => {
    assert.equal(keyUrlName('In which State/Province was the moth found?'), 'in-which-state-province-was-the-moth-found');
    assert.equal(keyUrlName('Small (4mm to 11mm)'), 'small-4mm-to-11mm');
    assert.equal(keyUrlName('Very Large - Greater than 34mm'), 'very-large-greater-than-34mm');
  });

  test('drops accents rather than the letters carrying them', () => {
    assert.equal(keyUrlName('Montréal'), 'montreal');
  });
});

describe('keyUrlNameProblems', () => {
  test('finds none in the real key, so every link names one character', () => {
    const matrix = JSON.parse(readFileSync(resolve(ROOT, 'data/key-matrix.json'), 'utf8')) as { characters: Character[] };
    assert.deepEqual(keyUrlNameProblems(buildQuestionGroups(matrix.characters)), []);
  });

  test('reports two questions that differ only in punctuation', () => {
    const problems = keyUrlNameProblems(buildQuestionGroups([
      char(0, 'Forewing color?', 'Black'),
      char(1, 'Forewing colour', 'Black'),
      char(2, 'Forewing color', 'Brown'),
    ]));
    assert.equal(problems.length, 1);
    assert.match(problems[0]!, /"Forewing color\?" and "Forewing color" are both named "forewing-color"/);
  });

  test('reports two states of one question with the same name, but not across questions', () => {
    const problems = keyUrlNameProblems(buildQuestionGroups([
      char(0, 'Stigma?', 'Yes'),
      char(1, 'Stigma?', 'yes!'),
      char(2, 'Tufts?', 'Yes'),
    ]));
    assert.deepEqual(problems, ['states "Yes" and "yes!" of "Stigma?" are both named "yes"']);
  });

  test('reports a name with nothing left in it', () => {
    assert.equal(keyUrlNameProblems(buildQuestionGroups([char(0, '??', 'Yes')])).length, 1);
  });
});

describe('selectionToSearch', () => {
  test('is empty when nothing is ticked', () => {
    assert.equal(selectionToSearch(new Map(), groups), '');
    assert.equal(selectionToSearch(new Map([['In which month was the moth found?', new Set<number>()]]), groups), '');
  });

  test('names each question once, its states in the key\'s order', () => {
    const selection: Selection = new Map([
      ['In which month was the moth found?', new Set([3, 2])],
      ['In which State/Province was the moth found?', new Set([0])],
    ]);
    assert.equal(
      selectionToSearch(selection, groups),
      '?in-which-state-province-was-the-moth-found=washington&in-which-month-was-the-moth-found=june,july',
    );
  });
});

describe('searchToSelection', () => {
  test('reads back what selectionToSearch wrote', () => {
    const selection: Selection = new Map([
      ['In which State/Province was the moth found?', new Set([0, 1])],
      ['Approximate size (forewing length)', new Set([4])],
    ]);
    const back = searchToSelection(selectionToSearch(selection, groups), groups);
    assert.deepEqual(back, { selection, unmatched: [] });
  });

  test('ticks what it can and reports what the key does not have', () => {
    const { selection, unmatched } = searchToSelection(
      '?in-which-month-was-the-moth-found=june,smarch&wing-shape=round',
      groups,
    );
    assert.deepEqual(selection, new Map([['In which month was the moth found?', new Set([2])]]));
    assert.deepEqual(unmatched, ['in-which-month-was-the-moth-found=smarch', 'wing-shape']);
  });

  test('ignores parameters other sites add to shared links', () => {
    const { selection, unmatched } = searchToSelection(
      '?utm_source=newsletter&fbclid=abc&in-which-month-was-the-moth-found=july',
      groups,
    );
    assert.deepEqual(selection, new Map([['In which month was the moth found?', new Set([3])]]));
    assert.deepEqual(unmatched, []);
  });

  test('merges a question named twice', () => {
    const { selection } = searchToSelection(
      '?in-which-month-was-the-moth-found=june&in-which-month-was-the-moth-found=july',
      groups,
    );
    assert.deepEqual(selection, new Map([['In which month was the moth found?', new Set([2, 3])]]));
  });

  test('forgives a name typed by hand, with capitals, spaces or escapes', () => {
    const { selection, unmatched } = searchToSelection(
      '?In-Which-Month-Was-The-Moth-Found=June&in%20which%20State%2FProvince%20was%20the%20moth%20found%3F=Idaho',
      groups,
    );
    assert.deepEqual(selection, new Map([
      ['In which month was the moth found?', new Set([2])],
      ['In which State/Province was the moth found?', new Set([1])],
    ]));
    assert.deepEqual(unmatched, []);
  });

  test('skips empty values, stray commas, and a question named with no state', () => {
    const { selection, unmatched } = searchToSelection(
      '?in-which-month-was-the-moth-found=june,,july,&approximate-size-forewing-length=&in-which-state-province-was-the-moth-found',
      groups,
    );
    assert.deepEqual(selection, new Map([['In which month was the moth found?', new Set([2, 3])]]));
    assert.deepEqual(unmatched, []);
  });

  test('reports names only as letters, digits and hyphens, never as the text in the link', () => {
    const { unmatched } = searchToSelection('?Your%20account%20is%20locked,%20call%20555-0100', groups);
    assert.deepEqual(unmatched, ['your-account-is-locked-call-555-0100']);
  });

  test('ignores a name with no letters or digits at all', () => {
    assert.deepEqual(searchToSelection('?%3F%3F=x', groups), { selection: new Map(), unmatched: [] });
  });

  test('is empty for an empty query string', () => {
    assert.deepEqual(searchToSelection('', groups), { selection: new Map(), unmatched: [] });
  });
});
