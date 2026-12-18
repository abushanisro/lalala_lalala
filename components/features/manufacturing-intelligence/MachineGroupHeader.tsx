'use client';

import { Fragment, type ReactNode } from 'react';

export function MachineGroupHeader({
  label,
  machineName,
  operations,
  time,
  setups,
  cost,
  share,
  open,
  onToggle,
}: {
  label?: ReactNode;
  machineName?: string;
  operations: number;
  time: string | null;
  setups: string | null;
  cost: string;
  share: string;
  open: boolean;
  onToggle: () => void;
}) {
  const named = label !== undefined;
  const marker = <span aria-hidden>{open ? '▾' : '▸'}</span>;
  const facts: { key: string; text: string }[] = [
    {
      key: 'operations',
      text: named
        ? `${operations.toString()} operations`
        : `All ${operations.toString()} operations`,
    },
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
      <span
        className={`tabular-nums text-foreground ${named ? 'text-sm font-medium' : 'text-xs font-medium'}`}
      >
        {cost}
      </span>
      <span className="ml-2 text-xs tabular-nums text-muted-foreground">{share}%</span>
    </span>
  );
  return (
    <div
      className="flex items-stretch border-b border-border/20 bg-muted/30"
      data-testid={named ? 'machine-group' : 'machine-group-together'}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className={`min-w-0 flex-1 pl-2 text-left transition-colors hover:bg-muted/40 ${named ? 'py-1.5' : 'flex items-baseline justify-between py-1'}`}
      >
        {named ? (
          <>
            <span className="flex items-baseline justify-between">
              <span className="min-w-0 flex-1 pl-[26px] pr-2 text-sm font-medium text-foreground">
                {marker} {label}
              </span>
              {sum}
            </span>
            {machineName && (
              <span
                className="mt-0.5 block break-words pl-[26px] pr-2 text-xs text-muted-foreground"
                data-testid="machine-group-name"
              >
                {machineName}
              </span>
            )}
            {said}
          </>
        ) : (
          <>
            {said}
            {sum}
          </>
        )}
      </button>
      <div aria-hidden className="w-[54px] shrink-0" />
    </div>
  );
}
