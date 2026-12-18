'use client';

import { SCENARIO_FIELD_CLASS } from './scenario-field';

import type { ReactNode } from 'react';

interface ScenarioFactoryFieldProps {
  factories: readonly { location: string }[] | undefined;
  factory: string;
  onChange: (factory: string) => void;
  currency: { code: string; symbol: string } | undefined;
  children?: ReactNode;
}

export function ScenarioFactoryField({
  factories,
  factory,
  onChange,
  currency,
  children,
}: ScenarioFactoryFieldProps) {
  return (
    <div data-testid="scenario-factory">
      <div className="flex items-center gap-2">
        <select
          aria-label="Digital Factory"
          value={factory}
          onChange={(e) => {
            onChange(e.target.value);
          }}
          className={`${SCENARIO_FIELD_CLASS} flex-1 font-medium`}
        >
          {!factories && <option value={factory}>{factory}</option>}
          {(factories ?? []).map((f) => (
            <option key={f.location} value={f.location}>
              {f.location}
            </option>
          ))}
        </select>
        {currency && (
          <span
            data-testid="scenario-factory-currency"
            title={`The factory's own currency: ${currency.code}`}
            className="shrink-0 rounded-md bg-primary/10 px-2 py-1 text-[11px] font-semibold tabular-nums text-primary"
          >
            {currency.symbol} {currency.code}
          </span>
        )}
      </div>
      {children}
    </div>
  );
}
