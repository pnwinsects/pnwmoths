// The Identify selection as a query string (#482, ADR 0065): each ticked character is
// named by its question and its state, so a link survives edits to the key that would
// renumber the characters (a character's number is its column in data/key-scores.csv,
// ADR 0048).
//
//   /identify/?in-which-state-province-was-the-moth-found=washington&in-which-month-was-the-moth-found=june,july
//
// No DOM: pnwm-identify reads and writes the URL, scripts/build-key.ts checks the names.
import type { QuestionGroups, Selection } from './key-filter.ts';

/**
 * The name a question or a state goes by in a link: lower case, accents dropped, and
 * every run of other characters (spaces, slashes, brackets, punctuation) a single hyphen.
 * "In which State/Province was the moth found?" → "in-which-state-province-was-the-moth-found".
 */
export function keyUrlName(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

/**
 * Every way the key's names fail to identify one character: a question or state whose
 * name is empty, two questions with the same name, or two states of one question with
 * the same name. scripts/build-key.ts fails the build on any, because a link could not
 * tell those characters apart.
 */
export function keyUrlNameProblems(groups: QuestionGroups): string[] {
  const problems: string[] = [];
  const questionByName = new Map<string, string>();
  for (const [question, chars] of groups) {
    const qName = keyUrlName(question);
    if (!qName) problems.push(`question "${question}" has no letters or digits to name it by`);
    const other = questionByName.get(qName);
    if (other !== undefined) problems.push(`questions "${other}" and "${question}" are both named "${qName}"`);
    questionByName.set(qName, question);
    const stateByName = new Map<string, string>();
    for (const c of chars) {
      const sName = keyUrlName(c.state);
      if (!sName) problems.push(`state "${c.state}" of "${question}" has no letters or digits to name it by`);
      const otherState = stateByName.get(sName);
      if (otherState !== undefined) {
        problems.push(`states "${otherState}" and "${c.state}" of "${question}" are both named "${sName}"`);
      }
      stateByName.set(sName, c.state);
    }
  }
  return problems;
}

/**
 * The query string for a selection, with its leading "?", or "" when nothing is ticked.
 * Questions and states come in the key's own order, so the same selection always gives
 * the same link. The names are only letters, digits and hyphens, so nothing needs escaping.
 */
export function selectionToSearch(selection: Selection, groups: QuestionGroups): string {
  const parts: string[] = [];
  for (const [question, chars] of groups) {
    const ids = selection.get(question);
    if (!ids || ids.size === 0) continue;
    const states = chars.filter(c => ids.has(c.id)).map(c => keyUrlName(c.state));
    if (states.length > 0) parts.push(`${keyUrlName(question)}=${states.join(',')}`);
  }
  return parts.length > 0 ? `?${parts.join('&')}` : '';
}

/** Parameters that sites and apps add to links they pass on; they are not characters. */
const FOREIGN_PARAMETER = /^(utm_|fbclid$|gclid$|mc_)/;

/**
 * The selection a query string names, and what it names that the key does not have,
 * as `question` or `question=state`, so the page can say so instead of quietly showing
 * a different selection. Incoming names are put through keyUrlName first, so a link
 * typed by hand with capitals or spaces still works, and what is reported back holds
 * only letters, digits and hyphens, never a sentence someone wrote into the link.
 */
export function searchToSelection(
  search: string,
  groups: QuestionGroups,
): { selection: Selection; unmatched: string[] } {
  const byName = new Map<string, { question: string; states: Map<string, number> }>();
  for (const [question, chars] of groups) {
    byName.set(keyUrlName(question), {
      question,
      states: new Map(chars.map(c => [keyUrlName(c.state), c.id])),
    });
  }

  const selection: Selection = new Map();
  const unmatched: string[] = [];
  for (const [rawName, value] of new URLSearchParams(search)) {
    if (FOREIGN_PARAMETER.test(rawName)) continue;
    const name = keyUrlName(rawName);
    if (!name) continue;
    const entry = byName.get(name);
    if (!entry) {
      unmatched.push(name);
      continue;
    }
    const ids = selection.get(entry.question) ?? new Set<number>();
    for (const state of value.split(',').map(keyUrlName).filter(Boolean)) {
      const id = entry.states.get(state);
      if (id === undefined) unmatched.push(`${name}=${state}`);
      else ids.add(id);
    }
    if (ids.size > 0) selection.set(entry.question, ids);
  }
  return { selection, unmatched };
}
