'use client';

import { useId, useState } from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { ConciseNote } from '@/components/ui/concise-note';
import { CheckCircle2, Pencil, Search } from '@/components/ui/icons';
import { Input } from '@/components/ui/input';
import type { Answer, Entry, NeedKind, Option } from '@/lib/intake/conversation';

/** What the whole list a question can be answered from holds, as the picker names it. */
const LISTED: Partial<Record<NeedKind, string>> = { grade: 'materials', process: 'processes', location: 'places' };

const ROW = 'flex items-center gap-3 rounded-xl border px-3 py-2 text-sm transition-colors';
const MARK = 'flex h-5 w-5 shrink-0 items-center justify-center rounded-md border text-xs font-medium tabular-nums';
const marked = (on: boolean): string => `${MARK} ${on ? 'border-primary bg-primary text-primary-foreground' : 'border-border text-muted-foreground'}`;
const rowOf = (on: boolean): string => (on ? 'border-primary bg-primary/5' : 'border-transparent');

/**
 * One question of a build, with its answers. The few suggested answers are named and nothing more, the recommended one marked and
 * chosen; why each is suggested is folded under them. Any other answer of the list the question draws on (every material of the
 * database for the part's process, say) is found in the picker, by search; an answer the list does not hold can still be typed.
 */
export function QuestionCard({ entry, onAnswer }: { entry: Extract<Entry, { kind: 'question' }>; onAnswer: (answer: Answer) => Promise<string | null> }) {
  const { question, answer } = entry;
  const [chosen, setChosen] = useState<string | null>(question.pick);
  const [own, setOwn] = useState('');
  const [why, setWhy] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const listId = useId();
  if (answer) {
    return (
      <p className="flex items-start gap-3 text-sm text-muted-foreground">
        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" />
        <span><span className="font-medium text-foreground">{question.text}</span> {answer.action === 'skip' ? 'Skipped.' : answer.value}</span>
      </p>
    );
  }
  // What is typed searches the answers; words that find none leave the question's own offers in place (the build may have put there
  // the answers those words could mean).
  const words = own.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const found = words.length > 0 ? question.choices.filter(choice => words.every(word => choice.toLowerCase().includes(word))).slice(0, 5) : [];
  const offered: Option[] = found.length > 0 ? found.map(value => ({ value })) : question.options;
  const reasons = offered.filter(option => option.why);
  const typed = chosen === null && own.trim() !== '';
  // An answer taken from the whole list that is not one of the rows above: the picker then shows it as what is chosen.
  const picked = chosen !== null && !offered.some(option => option.value === chosen) ? chosen : null;
  const listed = LISTED[question.need.kind] ?? 'answers';
  const value = chosen ?? own.trim();
  const submit = async (given: Answer) => {
    setSending(true);
    setWhy(null);
    const refused = await onAnswer(given);
    setSending(false);
    if (refused) setWhy(refused);
  };
  return (
    <form aria-label={question.text} className="rounded-2xl border border-border bg-card shadow-sm" onSubmit={event => { event.preventDefault(); if (value !== '') void submit({ action: 'accept', value }); }}>
      <div className="px-4 pt-4">
        <p className="font-medium text-foreground">{question.text}</p>
        <ConciseNote text={question.hint} className="mt-0.5 text-sm text-muted-foreground" />
      </div>
      <div className="space-y-1 p-2 pt-3">
        {offered.map((option, i) => {
          const on = chosen === option.value;
          // `relative`: the hidden radio is placed in its own row. Placed by the page's wrapper instead, it sat below the chat's scroll
          // area, and focusing it on a click scrolled the whole page past the conversation (a blank screen).
          return (
            <label key={option.value} className={`${ROW} relative cursor-pointer has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring ${on ? rowOf(true) : 'border-transparent hover:bg-muted/60'}`}>
              <input type="radio" name={`question-${entry.id.toString()}`} className="sr-only" checked={on} onChange={() => { setChosen(option.value); }} />
              <span aria-hidden className={marked(on)}>{i + 1}</span>
              <span className="min-w-0 flex-1 font-medium text-foreground">{option.value}</span>
              {question.pick === option.value && <Badge variant="outline" className="shrink-0 border-primary">Recommended</Badge>}
            </label>
          );
        })}
        {reasons.length > 0 && (
          <details className="px-3" data-testid="question-reasons">
            <summary className="cursor-pointer select-none py-1.5 text-xs font-medium text-foreground/80 hover:text-foreground hover:underline">Why these</summary>
            <ul className="space-y-1 pb-1 text-xs text-muted-foreground">
              {reasons.map(option => <li key={option.value}><span className="font-medium text-foreground">{option.value}:</span> {option.why}</li>)}
            </ul>
          </details>
        )}
        {question.choices.length > 0 && (
          <div className={`${ROW} py-1.5 ${rowOf(picked !== null)}`} data-testid="question-list">
            <span aria-hidden className={marked(picked !== null)}><Search className="h-3 w-3" /></span>
            <label htmlFor={listId} className="sr-only">Choose from all {question.choices.length} {listed}</label>
            <Combobox
              id={listId} options={question.choices.map(choice => ({ value: choice, label: choice }))} {...(picked !== null ? { value: picked } : {})}
              onValueChange={next => { setChosen(next); setOwn(''); }}
              placeholder={`All ${question.choices.length.toString()} ${listed}`} searchPlaceholder={`Search the ${listed}`} emptyText="None matches."
              className="h-8 border-none bg-transparent px-0 shadow-none hover:bg-transparent"
            />
          </div>
        )}
        <div className={`${ROW} py-1.5 focus-within:border-primary ${rowOf(typed)}`}>
          <span aria-hidden className={marked(typed)}><Pencil className="h-3 w-3" /></span>
          <Input value={own} aria-label="Your own answer" placeholder={question.choices.length > 0 ? 'Something else: type to search, or write your own' : question.options.length > 0 ? 'Something else: type your own' : 'Type your answer'}
            className="h-8 border-none bg-transparent px-0 shadow-none focus-visible:ring-0 focus-visible:ring-offset-0"
            onChange={event => { setOwn(event.target.value); setChosen(null); }} />
        </div>
        {why && <p className="px-3 text-sm text-destructive" role="alert">{why}</p>}
      </div>
      <div className="flex items-center justify-between gap-3 border-t border-border px-4 py-3">
        <p className="text-xs text-muted-foreground">{question.skip}</p>
        <div className="flex shrink-0 items-center gap-2">
          <Button type="button" variant="ghost" size="sm" disabled={sending} onClick={() => { void submit({ action: 'skip' }); }}>Skip</Button>
          <Button type="submit" size="sm" disabled={sending || value === ''}>Next</Button>
        </div>
      </div>
    </form>
  );
}
