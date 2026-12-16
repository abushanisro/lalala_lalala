'use client';

import { Fragment, type ReactNode } from 'react';

/**
 * The row above a machine's operations in Direct Process Costs: the machine named once, with what all its operations take together
 * (time, the part's setups on it, cost and share). The operations under it then say only what each one is.
 */
export function MachineGroupHeader({ label, machineName, operations, time, setups, cost, share }: {
  /** Process and category, as the rows state them ("Machining › 5 Axis Mill"). */
  label: ReactNode;
  machineName: string;
  operations: number;
  /** The operations' cycle times together, as the rows print a time; null when none has one. */
  time: string | null;
  /** The part's setups on this machine for all of its work ("2 setups"), as the route states them; null when it states none. */
  setups: string | null;
  cost: string;
  /** The share of the part's cost, as the rows print it ("18.2"). */
  share: string;
}) {
  const facts: { key: string; text: string }[] = [
    { key: 'operations', text: `${operations.toString()} operations` },
    ...(time ? [{ key: 'time', text: time }] : []),
    ...(setups ? [{ key: 'setups', text: setups }] : []),
  ];
  return (
    <div className="flex items-stretch border-b border-border/20 bg-muted/30" data-testid="machine-group">
      <div className="min-w-0 flex-1 py-1.5 pl-2">
        <div className="flex items-baseline justify-between">
          <div className="min-w-0 flex-1 pl-[26px] pr-2 text-sm font-medium text-foreground">{label}</div>
          <div className="shrink-0 pr-2 text-right">
            <span className="text-sm font-medium tabular-nums text-foreground">{cost}</span>
            <span className="ml-2 text-xs tabular-nums text-muted-foreground">{share}%</span>
          </div>
        </div>
        {/* Under the names, across the row's whole width. The machine's whole name: it is said here only, so it is never cut short. */}
        <div className="mt-0.5 break-words pl-[26px] pr-2 text-xs text-muted-foreground" data-testid="machine-group-name">{machineName}</div>
        <div className="flex flex-wrap items-center gap-x-1.5 pl-[26px] pr-2 text-xs text-muted-foreground">
          {facts.map((fact, at) => (
            <Fragment key={fact.key}>
              {at > 0 && <span aria-hidden>·</span>}
              <span data-testid={`machine-group-${fact.key}`}>{fact.text}</span>
            </Fragment>
          ))}
        </div>
      </div>
      {/* The width of a row's Edit and Remove buttons, so the group's cost stands in the rows' own column. */}
      <div aria-hidden className="w-[54px] shrink-0" />
    </div>
  );
}
