'use client';

import { Fragment, type ReactNode } from 'react';

import { Edit } from '@/components/ui/icons';

/**
 * What a machine's operations take together in Direct Process Costs: how many they are, their time, the part's setups on the machine,
 * their cost and its share. It is the row the machine's operations drop down from: closed, the machine is one row of the list.
 *
 * With a `label` and the machine's name it is the row above the operations, naming the machine once so the rows under it say only
 * what each one is; its Edit (`onEdit`) is for the machine, not for one operation. Without them it is the line under the machine's own
 * row (the row that already names the machine, and keeps its own Edit and Remove): the same figures for all of the machine's
 * operations, that row included.
 */
export function MachineGroupHeader({ label, machineName, operations, time, setups, cost, share, open, onToggle, onEdit, editing = false }: {
  /** Process and category, as the rows state them ("Machining › 5 Axis Mill"). Left out under the machine's own row. */
  label?: ReactNode;
  /** The machine's name. Left out under the machine's own row, which states it. */
  machineName?: string;
  operations: number;
  /** The operations' cycle times together, as the rows print a time; null when none has one. */
  time: string | null;
  /** The part's setups on this machine for all of its work ("2 setups"), as the route states them; null when it states none. */
  setups: string | null;
  cost: string;
  /** The share of the part's cost, as the rows print it ("18.2"). */
  share: string;
  /** The operations are shown under the row. */
  open: boolean;
  onToggle: () => void;
  /** Opens what changes the machine of all the operations; left out where there is nothing to choose from. */
  onEdit?: () => void;
  /** That is open. */
  editing?: boolean;
}) {
  const named = label !== undefined;
  const marker = <span aria-hidden>{open ? '▾' : '▸'}</span>;
  const facts: { key: string; text: string }[] = [
    { key: 'operations', text: named ? `${operations.toString()} operations` : `All ${operations.toString()} operations` },
    ...(time ? [{ key: 'time', text: time }] : []),
    ...(setups ? [{ key: 'setups', text: setups }] : []),
  ];
  const said = (
    <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 pl-[26px] pr-2 text-xs text-muted-foreground">
      {!named && marker}
      {facts.map((fact, at) => (
        <Fragment key={fact.key}>
          {at > 0 && <span aria-hidden>·</span>}
          <span data-testid={`machine-group-${fact.key}`}>{fact.text}</span>
        </Fragment>
      ))}
    </span>
  );
  const sum = (
    <span className="shrink-0 pr-2 text-right">
      <span className={`tabular-nums text-foreground ${named ? 'text-sm font-medium' : 'text-xs font-medium'}`}>{cost}</span>
      <span className="ml-2 text-xs tabular-nums text-muted-foreground">{share}%</span>
    </span>
  );
  return (
    <div className="flex items-stretch border-b border-border/20 bg-muted/30" data-testid={named ? 'machine-group' : 'machine-group-together'}>
      {/* The whole row opens and closes the operations, as a row opens its own details. */}
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className={`min-w-0 flex-1 pl-2 text-left transition-colors hover:bg-muted/40 ${named ? 'py-1.5' : 'flex items-baseline justify-between py-1'}`}
      >
        {named ? (
          <>
            <span className="flex items-baseline justify-between">
              <span className="min-w-0 flex-1 pl-[26px] pr-2 text-sm font-medium text-foreground">{marker} {label}</span>
              {sum}
            </span>
            {/* Under the names, across the row's whole width. The machine's whole name: it is said here only, so it is never cut short. */}
            {machineName && (
              <span className="mt-0.5 block break-words pl-[26px] pr-2 text-xs text-muted-foreground" data-testid="machine-group-name">{machineName}</span>
            )}
            {said}
          </>
        ) : (
          <>{said}{sum}</>
        )}
      </button>
      {/* The width of a row's Edit and Remove buttons, so the figures stand in the rows' own column; Edit in Edit's own place. */}
      <div className="flex w-[54px] shrink-0 items-center">
        {onEdit && (
          <button
            type="button"
            onClick={onEdit}
            aria-expanded={editing}
            aria-label={`Change the machine of ${machineName ?? 'these operations'}'s ${operations.toString()} operations`}
            title="Change the machine of all its operations"
            className={`flex h-6 w-[26px] items-center justify-center rounded-sm transition-colors hover:text-foreground ${editing ? 'text-foreground' : 'text-muted-foreground/60'}`}
          >
            <Edit className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </div>
  );
}
