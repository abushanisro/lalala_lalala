'use client';

import { SCENARIO_FIELD_CLASS } from './scenario-field';

import type { ReactNode } from 'react';

interface ScenarioFactoryFieldProps {
  /** Every Digital Factory the backend knows; undefined while they load (the staged one is then the only option). */
  factories: readonly { location: string }[] | undefined;
  /** The staged Digital Factory. */
  factory: string;
  onChange: (factory: string) => void;
  /** The factory's own currency: the one the part is costed in. Undefined while it loads. */
  currency: { code: string; symbol: string } | undefined;
  /** What follows from the factory, under it: its region, where it is rated by region. */
  children?: ReactNode;
}

/**
 * Where the part is made: the choice that sets its rates and the currency it is costed in (the Scenario tab's first field). The
 * factory's own currency is shown beside it; the currency the cost is shown in is chosen in the Currency & Ask Price section.
 */
export function ScenarioFactoryField({ factories, factory, onChange, currency, children }: ScenarioFactoryFieldProps) {
  return (
    <div data-testid="scenario-factory">
      <div className="flex items-center gap-2">
        <select
          aria-label="Digital Factory"
          value={factory}
          onChange={(e) => { onChange(e.target.value); }}
          className={`${SCENARIO_FIELD_CLASS} flex-1 font-medium`}
        >
          {!factories && <option value={factory}>{factory}</option>}
          {(factories ?? []).map((f) => (
            <option key={f.location} value={f.location}>{f.location}</option>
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
