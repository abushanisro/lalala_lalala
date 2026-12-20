'use client';

import { useState } from 'react';

import { ListSearch } from '@/components/features/intake/ListSearch';
import { Button } from '@/components/ui/button';
import { CheckCircle2, Trash2, Undo2 } from '@/components/ui/icons';
import { Input } from '@/components/ui/input';
import type {
  OptionDfm,
  ProcessReview,
  ProcessSuggestion,
} from '@/lib/api/drawing-readings';
import { preselection, processName } from '@/lib/intake/process-review';

const OK = {
  build: 'OK, go on',
  planner: 'OK, go on',
  ask: 'OK, create and cost',
} as const;

const NONE_COSTED = {
  build:
    'None of these processes is costed in this installation: the parts are created without a cost.',
  planner:
    'None of these processes is costed in this installation: the planner is told so.',
  ask: 'None of these processes is costed in this installation: the parts are created without a cost.',
} as const;

export function ProcessReviewCard({
  review,
  groups = [],
  from,
  approved,
  removed: leftOut,
  passed = false,
  busy,
  onApprove,
  onShowPart,
}: {
  review: ProcessReview;
  groups?: readonly string[];
  from: 'build' | 'planner' | 'ask';
  approved?: (string | null)[] | undefined;
  removed?: string[] | undefined;
  passed?: boolean;
  busy: boolean;
  onApprove: (
    chosen: (string | null)[],
    typed: (string | null)[],
    removed: boolean[],
  ) => Promise<string | null>;
  onShowPart?: (part: string) => void;
}) {
  const [removed, setRemoved] = useState<boolean[]>(() =>
    review.suggestions.map(() => false),
  );
  const [chosen, setChosen] = useState<(string | null)[]>(() => preselection(review));
  const [typed, setTyped] = useState<string[]>(() => review.suggestions.map(() => ''));
  const [why, setWhy] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  if (approved) {
    return (
      <div className="flex items-start gap-3 text-sm text-muted-foreground">
        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" />
        <div className="min-w-0">
          <p className="font-medium text-foreground">Processes approved</p>
          <ul className="mt-0.5 space-y-0.5">
            {review.suggestions.map((suggestion, i) => {
              const process = approved[i];
              return (
                <li key={i}>
                  <span className="text-foreground">{suggestion.part}</span>:{' '}
                  {process ? processName(process) : 'no process that is costed here'}
                </li>
              );
            })}
          </ul>
          {leftOut && leftOut.length > 0 && (
            <p className="mt-1">Removed, not costed: {leftOut.join(', ')}</p>
          )}
        </div>
      </div>
    );
  }
  const submit = async () => {
    setSending(true);
    setWhy(null);
    const refused = await onApprove(
      chosen,
      typed.map((words) => (words.trim() === '' ? null : words.trim())),
      removed,
    );
    setSending(false);
    if (refused) setWhy(refused);
  };
  const many = review.suggestions.length > 1;
  const removable = many && from !== 'planner' && !passed;
  const kept = review.suggestions.filter((_, i) => removed[i] !== true).length;
  const none = review.suggestions.every(
    (_, i) =>
      removed[i] === true ||
      ((chosen[i] ?? null) === null && (typed[i] ?? '').trim() === ''),
  );
  const setAt = (i: number, out: boolean) => {
    setRemoved((now) =>
      review.suggestions.map((_, at) => (at === i ? out : now[at] === true)),
    );
  };
  return (
    <section
      aria-label="Processes to review"
      className="rounded-2xl border border-border bg-card shadow-sm"
    >
      <div className="px-4 pt-4">
        <p className="font-medium text-foreground">
          {many
            ? `How these ${review.suggestions.length} parts could be made`
            : `How ${review.suggestions[0]?.part ?? 'the part'} could be made`}
        </p>
        {removable && (
          <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1">
            <p className="min-w-0 flex-1 text-xs text-muted-foreground">
              Remove the parts you do not want costed: the OK costs the others.
            </p>
            <div className="flex shrink-0 gap-1">
              {kept > 0 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 gap-1.5 px-2 text-xs text-muted-foreground hover:text-destructive"
                  disabled={busy || sending}
                  onClick={() => {
                    setRemoved(review.suggestions.map(() => true));
                  }}
                  title="Take every part off the list, then put back the ones to cost"
                >
                  <Trash2 className="h-3.5 w-3.5" /> Remove all
                </Button>
              )}
              {kept < review.suggestions.length && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 gap-1.5 px-2 text-xs"
                  disabled={busy || sending}
                  onClick={() => {
                    setRemoved(review.suggestions.map(() => false));
                  }}
                >
                  <Undo2 className="h-3.5 w-3.5" /> Put all back
                </Button>
              )}
            </div>
          </div>
        )}
      </div>
      <div className="divide-y divide-border">
        {review.suggestions.map((suggestion, i) =>
          removed[i] === true ? (
            <div key={i} className="flex items-center gap-3 px-4 py-2.5 text-sm">
              <p
                className="min-w-0 flex-1 truncate text-muted-foreground line-through"
                title={suggestion.part}
              >
                {suggestion.part}
              </p>
              <span className="shrink-0 text-xs text-muted-foreground">
                Removed, not costed
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 shrink-0 gap-1.5 px-2 text-xs"
                disabled={busy || sending}
                onClick={() => {
                  setAt(i, false);
                }}
              >
                <Undo2 className="h-3.5 w-3.5" /> Put back
              </Button>
            </div>
          ) : (
            <PartProcesses
              key={i}
              index={i}
              suggestion={suggestion}
              many={many}
              {...(onShowPart
                ? {
                    onShow: () => {
                      onShowPart(suggestion.part);
                    },
                  }
                : {})}
              groups={groups}
              chosen={chosen[i] ?? null}
              typed={typed[i] ?? ''}
              disabled={busy || sending || passed}
              {...(removable
                ? {
                    onRemove: () => {
                      setAt(i, true);
                    },
                  }
                : {})}
              onChoose={(process) => {
                setChosen((now) => now.map((was, at) => (at === i ? process : was)));
                setTyped((now) => now.map((was, at) => (at === i ? '' : was)));
              }}
              onType={(words) => {
                setTyped((now) => now.map((was, at) => (at === i ? words : was)));
              }}
            />
          ),
        )}
      </div>
      {review.sources.length > 0 && (
        <p className="border-t border-border px-4 py-3 text-xs text-muted-foreground">
          From the web:{' '}
          {review.sources.map((source, i) => (
            <span key={source.url}>
              {i > 0 && ', '}
              <a
                href={source.url}
                target="_blank"
                rel="noopener noreferrer"
                className="underline underline-offset-2 hover:text-foreground"
              >
                {source.title}
              </a>
            </span>
          ))}
        </p>
      )}
      {why && (
        <p className="px-4 pb-2 text-sm text-destructive" role="alert">
          {why}
        </p>
      )}
      <div className="flex items-center justify-end gap-3 border-t border-border px-4 py-3">
        {(passed || kept === 0 || none) && (
          <p className="mr-auto text-xs text-muted-foreground">
            {passed
              ? 'The plan went on from what you wrote instead, so there is nothing to approve here.'
              : kept === 0
                ? 'Every part is removed: put back the ones to cost.'
                : NONE_COSTED[from]}
          </p>
        )}
        {!passed && kept > 0 && kept < review.suggestions.length && (
          <p className="mr-auto text-xs text-muted-foreground">
            {kept} of {review.suggestions.length} parts are costed.
          </p>
        )}
        {!passed && (
          <Button
            type="button"
            size="sm"
            className="shrink-0"
            disabled={busy || sending || kept === 0}
            onClick={() => {
              void submit();
            }}
          >
            {OK[from]}
          </Button>
        )}
      </div>
    </section>
  );
}

function DfmCount({ dfm }: { dfm: OptionDfm }) {
  const hover = `Checked against the drawing: ${dfm.critical} critical, ${dfm.major} major, ${dfm.minor} minor.${dfm.unavailable > 0 ? ` ${dfm.unavailable} checks need the 3D model (walls, tool access, undercuts) and are not judged from a drawing.` : ''}${dfm.missing > 0 ? ` The drawing leaves ${dfm.missing} point${dfm.missing === 1 ? '' : 's'} open.` : ''}`;
  if (dfm.critical > 0)
    return (
      <span className="ml-2 text-xs font-medium text-destructive" title={hover}>
        {dfm.critical} critical
      </span>
    );
  if (dfm.major > 0)
    return (
      <span
        className="ml-2 text-xs font-medium text-amber-700 dark:text-amber-400"
        title={hover}
      >
        {dfm.major} major
      </span>
    );
  return (
    <span className="ml-2 text-xs text-muted-foreground" title={hover}>
      No drawing issue
    </span>
  );
}

const MOST_TYPED = 80;

function PartProcesses({
  index,
  suggestion,
  many,
  groups,
  chosen,
  typed,
  disabled,
  onChoose,
  onType,
  onRemove,
  onShow,
}: {
  index: number;
  suggestion: ProcessSuggestion;
  many: boolean;
  groups: readonly string[];
  chosen: string | null;
  typed: string;
  disabled: boolean;
  onChoose: (process: string) => void;
  onType: (words: string) => void;
  onRemove?: () => void;
  onShow?: () => void;
}) {
  const own = typed.trim() !== '';
  const rest = groups.filter(
    (group) => !suggestion.options.some((option) => option.processGroup === group),
  );
  const ROW =
    'flex items-center gap-3 rounded-xl border px-3 py-2 text-sm transition-colors';
  const MARK =
    'flex h-5 w-5 shrink-0 items-center justify-center rounded-md border text-xs font-medium tabular-nums';
  return (
    <fieldset className="p-2 pt-3" disabled={disabled}>
      <legend className="sr-only">{suggestion.part}</legend>
      {many && (
        <div className="flex items-center gap-2 px-2 pb-1">
          {onShow ? (
            <button
              type="button"
              onClick={onShow}
              title={`Show ${suggestion.part} beside the chat`}
              className="min-w-0 flex-1 truncate text-left text-sm font-medium text-foreground underline-offset-2 hover:underline"
            >
              {suggestion.part}
              {suggestion.refs.length > 1 && (
                <span className="ml-2 text-xs font-normal text-muted-foreground">
                  {suggestion.refs.length} parts
                </span>
              )}
            </button>
          ) : (
            <p
              className="min-w-0 flex-1 truncate text-sm font-medium text-foreground"
              title={suggestion.part}
            >
              {suggestion.part}
              {suggestion.refs.length > 1 && (
                <span className="ml-2 text-xs font-normal text-muted-foreground">
                  {suggestion.refs.length} parts
                </span>
              )}
            </p>
          )}
          {onRemove && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 shrink-0 gap-1.5 px-2 text-xs text-muted-foreground hover:text-destructive"
              onClick={onRemove}
              aria-label={`Remove ${suggestion.part}`}
              title="Do not cost this part: take it off the list"
            >
              <Trash2 className="h-3.5 w-3.5" /> Remove
            </Button>
          )}
        </div>
      )}
      <div className="space-y-1">
        {suggestion.options.map((option, i) => {
          const on = !own && chosen === option.processGroup;
          return (
            <label
              key={option.processGroup}
              title={option.why}
              className={`${ROW} relative ${option.available ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'} has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring ${on ? 'border-primary bg-primary/5' : option.available ? 'border-transparent hover:bg-muted/60' : 'border-transparent'}`}
            >
              <input
                type="radio"
                name={`process-${index}-${suggestion.part}`}
                className="sr-only"
                checked={on}
                disabled={!option.available}
                onChange={() => {
                  onChoose(option.processGroup);
                  onShow?.();
                }}
              />
              <span
                aria-hidden
                className={`${MARK} ${on ? 'border-primary bg-primary text-primary-foreground' : 'border-border text-muted-foreground'}`}
              >
                {i + 1}
              </span>
              <span className="min-w-0">
                <span className="font-medium text-foreground">
                  {processName(option.processGroup)}
                </span>
                {i === 0 && (
                  <span className="ml-2 text-xs font-medium text-primary">
                    Recommended
                  </span>
                )}
                {!option.available && (
                  <span className="ml-2 text-xs font-medium text-muted-foreground">
                    Not available in this installation
                  </span>
                )}
                {option.dfm && <DfmCount dfm={option.dfm} />}
                {on && option.dfm && option.dfm.issues.length > 0 && (
                  <span className="mt-1 block space-y-0.5">
                    {option.dfm.issues.map((issue, k) => (
                      <span
                        key={k}
                        className="block text-xs leading-snug text-muted-foreground"
                      >
                        <span
                          className={
                            issue.severity === 'critical'
                              ? 'font-medium text-destructive'
                              : 'font-medium text-amber-700 dark:text-amber-400'
                          }
                        >
                          {issue.title}.
                        </span>{' '}
                        {issue.recommendation}
                      </span>
                    ))}
                  </span>
                )}
              </span>
            </label>
          );
        })}
        {rest.length > 0 && (
          <ListSearch
            rest={rest}
            listed="processes"
            label={`Search processes for ${suggestion.part}`}
            onChoose={onType}
          />
        )}
        <label
          className={`${ROW} cursor-text has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring ${own ? 'border-primary bg-primary/5' : 'border-transparent hover:bg-muted/60'}`}
        >
          <span
            aria-hidden
            className={`${MARK} ${own ? 'border-primary bg-primary text-primary-foreground' : 'border-border text-muted-foreground'}`}
          >
            {suggestion.options.length + 1}
          </span>
          <Input
            type="text"
            value={typed}
            maxLength={MOST_TYPED}
            onChange={(event) => {
              onType(event.target.value);
            }}
            placeholder="Type something else"
            aria-label={`Another process for ${suggestion.part}`}
            title="Made another way? Type the process in your own words"
            className="h-7 min-w-0 flex-1 border-0 bg-transparent px-0 text-sm shadow-none focus-visible:ring-0 focus-visible:ring-offset-0"
          />
        </label>
      </div>
    </fieldset>
  );
}
