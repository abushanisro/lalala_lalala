import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { QuestionCard, listOrder } from '@/components/features/intake/QuestionCard';
import type { Answer, Entry, Question } from '@/lib/intake/conversation';

type Asked = Extract<Entry, { kind: 'question' }>;

// A made-up part with no material on its drawing: two suggested grades, and the whole list of the database behind them.
const QUESTION: Question = {
  need: { kind: 'grade', part: 'bracket.pdf' }, text: 'Which material is Bracket made of?',
  hint: 'The drawing names no material. These are suggested: choose one, or type one to search the Stock Machining materials.',
  options: [{ value: 'Aluminum 6061', why: 'Suggested. A milled block with tapped holes.' }, { value: 'Steel 1045', why: 'Suggested. It could be carbon steel plate.' }],
  pick: 'Aluminum 6061', choices: ['Aluminum 6061', 'Aluminum 7075', 'Steel 1045', 'Stainless 304'], skip: 'Skip: the part is left with no cost.',
};
const html = (question: Partial<Question> = {}, answer: Answer | null = null) => {
  const entry: Asked = { kind: 'question', id: 7, question: { ...QUESTION, ...question }, answer };
  return renderToStaticMarkup(createElement(QuestionCard, { entry, onAnswer: () => Promise.resolve(null) }));
};
/** The markup's text, tags dropped. */
const text = (markup: string) => markup.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');

describe('a question of a build, with its answers', () => {
  it('names each suggested answer and marks the recommended one, which is chosen', () => {
    const markup = html();
    expect(text(markup)).toContain('|1|Aluminum 6061|Recommended|');
    expect(text(markup)).toContain('|2|Steel 1045|');
    expect(text(markup).match(/Recommended/g)).toHaveLength(1);
    expect(/<input[^>]*checked=""[^>]*>/.test(markup.slice(0, markup.indexOf('Steel 1045')))).toBe(true);
  });

  it('shows no reason for a suggestion, beside it or folded: the names and the recommended mark are the whole of it', () => {
    const markup = html();
    expect(markup).not.toContain('A milled block with tapped holes.');
    expect(markup).not.toContain('Why these');
    expect(markup).not.toContain('<details');
  });

  it('has one search row for the whole list, named for what the list holds, with no heading and no count over it', () => {
    const named = text(html({ list: 'Stock Machining materials' }));
    expect(named).toContain('|Search Stock Machining materials|');
    expect(named).not.toContain('|Stock Machining materials|4|');
    expect(text(html())).toContain('|Search materials|');                                  // a question kept before lists were named
    expect(text(html({ need: { kind: 'process', part: 'bracket.pdf' } }))).toContain('|Search processes|');
    expect(html({ choices: [] })).not.toContain('data-testid="question-list"');
  });

  it('shows what is chosen as the marked row, never in the search row', () => {
    const markup = html();
    const search = markup.slice(markup.indexOf('data-testid="question-list"'), markup.indexOf('</button>', markup.indexOf('data-testid="question-list"')));
    expect(search).not.toContain('Aluminum 6061');
    expect(text(markup).match(/Aluminum 6061/g)).toHaveLength(1);
  });

  it('lists the suggested answers first, in their order, then the others in the order of the list', () => {
    expect(listOrder(QUESTION)).toEqual({ suggested: ['Aluminum 6061', 'Steel 1045'], others: ['Aluminum 7075', 'Stainless 304'] });
    expect(listOrder({ options: [], choices: ['A', 'B'] })).toEqual({ suggested: [], others: ['A', 'B'] });
    // A suggestion the list does not hold is not put in it.
    expect(listOrder({ options: [{ value: 'Not in the list' }], choices: ['A'] })).toEqual({ suggested: [], others: ['A'] });
  });

  it('puts the whole list first, above the suggested answers', () => {
    const markup = html();
    expect(markup.indexOf('data-testid="question-list"')).toBeGreaterThan(-1);
    expect(markup.indexOf('data-testid="question-list"')).toBeLessThan(markup.indexOf('Aluminum 6061'));
  });

  it('says nothing on how to answer a question that has a list to search', () => {
    const markup = text(html());
    expect(markup).not.toContain('The drawing names no material.');
    expect(markup).not.toContain('These are suggested');
  });

  it('keeps the hint of a question answered only by typing or choosing, its first sentence shown', () => {
    const markup = text(html({ choices: [], hint: 'The drawing does not state it. Say the size in your own words.' }));
    expect(markup).toContain('|The drawing does not state it.');
  });

  it('still takes an answer typed by the person', () => {
    expect(html()).toContain('aria-label="Your own answer"');
  });

  it('is one line once answered', () => {
    expect(text(html({}, { action: 'accept', value: 'Aluminum 7075' }))).toContain('|Which material is Bracket made of?| Aluminum 7075|');
    expect(text(html({}, { action: 'skip' }))).toContain('Skipped.');
  });
});
