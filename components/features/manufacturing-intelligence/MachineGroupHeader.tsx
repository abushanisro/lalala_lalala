'use client';

import { Fragment, type ReactNode } from 'react';

/**
 * What a machine's operations take together in Direct Process Costs: how many they are, their time, the part's setups on the machine,
 * their cost and its share.
 *
 * With a `label` and the machine's name it is the row above the operations, naming the machine once so the rows under it say only
 * what each one is. Without them it is the line under the machine's own row (the row that already names the machine, and keeps its
 * own Edit and Remove): the same figures for all of the machine's operations, that row included.
 */
export function MachineGroupHeader({ label, machineName, operations, time, setups, cost, share }: {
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
}) {
  const named = label !== undefined;
  const facts: { key: string; text: string }[] = [
    { key: 'operations', text: named ? `${operations.toString()} operations` : `All ${operations.toString()} operations` },
    ...(time ? [{ key: 'time', text: time }] : []),
    ...(setups ? [{ key: 'setups', text: setups }] : []),
  ];
  const said = (
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 pl-[26px] pr-2 text-xs text-muted-foreground">
      {facts.map((fact, at) => (
        <Fragment key={fact.key}>
          {at > 0 && <span aria-hidden>·</span>}
          <span data-testid={`machine-group-${fact.key}`}>{fact.text}</span>
        </Fragment>
      ))}
    </div>
  );
  const sum = (
    <div className="shrink-0 pr-2 text-right">
      <span className={`tabular-nums text-foreground ${named ? 'text-sm font-medium' : 'text-xs font-medium'}`}>{cost}</span>
      <span className="ml-2 text-xs tabular-nums text-muted-foreground">{share}%</span>
    </div>
  );
  return (
    <div className="flex items-stretch border-b border-border/20 bg-muted/30" data-testid={named ? 'machine-group' : 'machine-group-together'}>
      {named ? (
        <div className="min-w-0 flex-1 py-1.5 pl-2">
          <div className="flex items-baseline justify-between">
            <div className="min-w-0 flex-1 pl-[26px] pr-2 text-sm font-medium text-foreground">{label}</div>
            {sum}
          </div>
          {/* Under the names, across the row's whole width. The machine's whole name: it is said here only, so it is never cut short. */}
          {machineName && (
            <div className="mt-0.5 break-words pl-[26px] pr-2 text-xs text-muted-foreground" data-testid="machine-group-name">{machineName}</div>
          )}
          {said}
        </div>
      ) : (
        <div className="flex min-w-0 flex-1 items-baseline justify-between py-1 pl-2">{said}{sum}</div>
      )}
      {/* The width of a row's Edit and Remove buttons, so the figures stand in the rows' own column. */}
      <div aria-hidden className="w-[54px] shrink-0" />
    </div>
  );
}
