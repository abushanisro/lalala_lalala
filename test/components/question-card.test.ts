import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { QuestionCard } from '@/components/features/intake/QuestionCard';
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

  it('offers the whole list the question draws on, named for what it holds', () => {
    expect(text(html())).toContain('|All 4 materials|');
    expect(text(html({ need: { kind: 'process', part: 'bracket.pdf' } }))).toContain('|All 4 processes|');
    expect(html({ choices: [] })).not.toContain('data-testid="question-list"');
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
