'use client';

import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { AlertTriangle, ArrowRight, CheckCircle2, Undo2 } from '@/components/ui/icons';
import type { Entry } from '@/lib/intake/conversation';
import { money } from '@/lib/workspace/mini-mi';

type Change = Extract<Entry, { kind: 'change' }>;
type Ask = Extract<Entry, { kind: 'ask' }>;
/** Why an undo could not be done, and whether it can be done anyway (the part was changed elsewhere since). Null: it was done. */
export type UndoRefusal = { why: string; canForce: boolean } | null;

const SHOWN_ROWS = 5;

/**
 * A change the chat made to the inputs of a part's cost: what was asked, the cost per part before and after as the cost engines
 * stored it, the cost rows that moved, any warning of the costing, and Undo. Every figure is the engines'; nothing is worked out here.
 */
export function ChangeCard({ entry, busy, onUndo }: { entry: Change; busy: boolean; onUndo: (force: boolean) => Promise<UndoRefusal> }) {
  const [refused, setRefused] = useState<UndoRefusal>(null);
  const [undoing, setUndoing] = useState(false);
  const undo = async (force: boolean) => {
    setUndoing(true);
    setRefused(await onUndo(force));
    setUndoing(false);
  };
  const more = entry.rows.length - SHOWN_ROWS;
  return (
    <article aria-label={`Change: ${entry.summary}`} className={`rounded-2xl border border-border bg-card shadow-sm ${entry.undone ? 'opacity-70' : ''}`}>
      <div className="px-4 pt-3">
        <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          <CheckCircle2 className="h-4 w-4 text-success" /> {entry.undone ? 'Change, undone' : 'Change applied'}
        </p>
        <p className="mt-1 break-words text-sm font-medium text-foreground">{entry.summary}</p>
      </div>
      <div className="px-4 py-3">
        <p className="text-xs text-muted-foreground">Cost per part</p>
        <p className="mt-0.5 flex flex-wrap items-baseline gap-x-2 gap-y-1 tabular-nums">
          <span className="text-base text-muted-foreground">{money(entry.before.total)}</span>
          <ArrowRight className="h-4 w-4 self-center text-muted-foreground" aria-label="to" />
          <span className="text-xl font-semibold text-foreground">{money(entry.after.total)}</span>
        </p>
        {entry.rows.length > 0 && (
          <ul className="mt-2 space-y-1 text-sm">
            {entry.rows.slice(0, SHOWN_ROWS).map(row => (
              <li key={`${row.kind}:${row.name}`} className="flex items-baseline justify-between gap-3">
                <span className="min-w-0 break-words text-muted-foreground">{row.name}</span>
                <span className="shrink-0 tabular-nums text-foreground">{money(row.before)} <span className="text-muted-foreground">to</span> {money(row.after)}</span>
              </li>
            ))}
            {more > 0 && <li className="text-xs text-muted-foreground">and {more} more {more === 1 ? 'row' : 'rows'}</li>}
          </ul>
        )}
        {entry.model && (
          <div className="mt-2 text-xs text-muted-foreground">
            <p className="text-foreground">3D model built again: {[entry.model.sizeMm.length, entry.model.sizeMm.width, entry.model.sizeMm.height].map(size => size.toLocaleString('en-US', { maximumFractionDigits: 1 })).join(' × ')} mm</p>
            {[...entry.model.assumptions, ...entry.model.notes].map(line => <p key={line} className="mt-0.5 break-words">{line}</p>)}
            {entry.model.holesLeftOut > 0 && <p className="mt-0.5">{entry.model.holesLeftOut} {entry.model.holesLeftOut === 1 ? 'hole does' : 'holes do'} not fit the model and {entry.model.holesLeftOut === 1 ? 'is' : 'are'} not in the cost.</p>}
          </div>
        )}
        {entry.warnings.map(warning => (
          <p key={warning} className="mt-2 flex items-start gap-1.5 text-xs text-muted-foreground"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" /> {warning}</p>
        ))}
      </div>
      {!entry.undone && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-2">
          <p className="min-w-0 text-xs text-muted-foreground" role={refused ? 'alert' : undefined}>{refused ? refused.why : 'The cost engines computed this from the changed inputs.'}</p>
          <div className="flex shrink-0 items-center gap-2">
            {refused?.canForce && <Button type="button" variant="outline" size="sm" disabled={busy || undoing} onClick={() => { void undo(true); }}>Undo anyway</Button>}
            <Button type="button" variant="ghost" size="sm" className="gap-1.5" disabled={busy || undoing} onClick={() => { void undo(false); }}>
              <Undo2 className="h-4 w-4 text-muted-foreground" /> Undo
            </Button>
          </div>
        </div>
      )}
    </article>
  );
}

/** A question the chat beside a part asks: its words, and the answers offered, each sent as the person's reply with one click. */
export function AskOptions({ entry, busy, onChoose }: { entry: Ask; busy: boolean; onChoose: (option: string) => void }) {
  return (
    <div className="space-y-2">
      <p className="whitespace-pre-wrap text-sm font-medium text-foreground">{entry.text}</p>
      {!entry.answered && entry.options.length > 0 && (
        <div className="flex flex-wrap gap-2" role="group" aria-label="Answers">
          {entry.options.map(option => (
            <Button key={option} type="button" variant="outline" size="sm" className="h-auto min-h-8 whitespace-normal rounded-full py-1 text-left" disabled={busy} onClick={() => { onChoose(option); }}>{option}</Button>
          ))}
        </div>
      )}
    </div>
  );
}
