'use client';

import { useState } from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { ConciseNote } from '@/components/ui/concise-note';
import { CheckCircle2, ChevronsUpDown, Pencil, Search } from '@/components/ui/icons';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import type { Answer, Entry, NeedKind, Option, Question } from '@/lib/intake/conversation';

/**
 * The lists that are searched, and what each holds where the question does not name it itself. A ladder of numbers (how many a
 * year, for how many years) is not one: a number is typed faster than it is found.
 */
const LISTED: Partial<Record<NeedKind, string>> = { grade: 'materials', process: 'processes', location: 'places' };

/** What a question's search lists: every answer of its list that is not already a row of the card. Nothing is shown twice. */
export function listRest(question: Pick<Question, 'choices'>, rows: readonly string[]): string[] {
  return question.choices.filter(value => !rows.includes(value));
}

const ROW = 'flex min-h-10 items-center gap-3 rounded-xl border px-3 py-2 text-sm transition-colors';
const MARK = 'flex h-5 w-5 shrink-0 items-center justify-center rounded-md border text-xs font-medium tabular-nums';
const marked = (on: boolean): string => `${MARK} ${on ? 'border-primary bg-primary text-primary-foreground' : 'border-border text-muted-foreground'}`;
const rowOf = (on: boolean): string => (on ? 'border-primary bg-primary/5' : 'border-transparent');

/**
 * The search of a question's list, as the first row of its answers: it is as wide as the rows and its list opens to that width, so
 * the two line up. It finds an answer and does not show one: what is chosen is the marked row under it. Its list holds only the
 * answers that are not rows already.
 */
function ListSearch({ rest, listed, onChoose }: { rest: readonly string[]; listed: string; onChoose: (value: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" role="combobox" aria-expanded={open} aria-label={`Search ${listed}`} data-testid="question-list"
          className={`${ROW} w-full border-border text-left text-muted-foreground hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring`}>
          <span aria-hidden className={marked(false)}><Search className="h-3 w-3" /></span>
          <span className="min-w-0 flex-1 truncate">Search {listed}</span>
          <ChevronsUpDown aria-hidden className="h-4 w-4 shrink-0 opacity-60" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" collisionPadding={12} className="w-(--radix-popover-trigger-width) p-0">
        <Command>
          <CommandInput placeholder={`Search ${listed}`} />
          <CommandList className="max-h-[min(300px,calc(var(--radix-popover-content-available-height)-44px))]">
            <CommandEmpty>None matches.</CommandEmpty>
            <CommandGroup>
              {rest.map(value => (
                <CommandItem key={value} value={value} className="font-normal text-foreground" onSelect={() => { onChoose(value); setOpen(false); }}>
                  <span className="truncate">{value}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/**
 * One question of a build, with its answers. First a search of the rest of the list the question draws on (every other material of
 * the database for the part's process, say); then the few suggested answers, named and nothing more, the recommended one marked and chosen;
 * last an answer of the person's own, typed.
 */
export function QuestionCard({ entry, onAnswer }: { entry: Extract<Entry, { kind: 'question' }>; onAnswer: (answer: Answer) => Promise<string | null> }) {
  const { question, answer } = entry;
  const [chosen, setChosen] = useState<string | null>(question.pick);
  const [own, setOwn] = useState('');
  const [why, setWhy] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  // An answer found in the whole list that is not one of the suggested rows: it becomes a row of its own, so what is chosen is always a row.
  const [fromList, setFromList] = useState<string | null>(null);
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
  const offers: Option[] = found.length > 0 ? found.map(value => ({ value })) : question.options;
  const offered: Option[] = fromList !== null && !offers.some(option => option.value === fromList) ? [...offers, { value: fromList }] : offers;
  const typed = chosen === null && own.trim() !== '';
  // The search is for a list worth searching, and holds what the rows do not: with nothing left to find there is no search.
  const listed = question.list ?? LISTED[question.need.kind];
  const rest = listed === undefined ? [] : listRest(question, offered.map(option => option.value));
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
        {/* A question with a list to search needs no words on how to answer it. One answered only by typing keeps its hint: what to type. */}
        {question.choices.length === 0 && <ConciseNote text={question.hint} className="mt-0.5 text-sm text-muted-foreground" />}
      </div>
      <div className="space-y-1 p-2 pt-3">
        {listed !== undefined && rest.length > 0 && (
          <ListSearch rest={rest} listed={listed}
            onChoose={next => { setChosen(next); setOwn(''); setFromList(next); }} />
        )}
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
