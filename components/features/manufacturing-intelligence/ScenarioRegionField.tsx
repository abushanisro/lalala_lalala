'use client';

import { formatPrice, formatRate, type CostRegion } from '@/lib/mhr/hr-rates-display';

import {
  SCENARIO_FIELD_CLASS,
  SCENARIO_HINT_CLASS,
  SCENARIO_LABEL_CLASS,
} from './scenario-field';

interface ScenarioRegionFieldProps {
  regions: readonly CostRegion[];
  shown: CostRegion;
  onPick: (region: string) => void;
}

export function ScenarioRegionField({
  regions,
  shown,
  onPick,
}: ScenarioRegionFieldProps) {
  return (
    <div className="mt-3" data-testid="scenario-region">
      <label
        htmlFor="scenario-region-select"
        className={`${SCENARIO_LABEL_CLASS} mb-1 block`}
      >
        Region
      </label>
      <select
        id="scenario-region-select"
        value={shown.region}
        onChange={(e) => {
          onPick(e.target.value);
        }}
        className={SCENARIO_FIELD_CLASS}
      >
        {regions.map((r) => (
          <option key={r.region} value={r.region}>
            {r.name}
          </option>
        ))}
      </select>
      <p className={`${SCENARIO_HINT_CLASS} mt-1.5`} data-testid="scenario-region-shown">
        <span className="font-medium text-foreground">{shown.name}</span> ·{' '}
        {shown.cluster}
        {shown.electricityPerKwh != null && shown.currency && (
          <> · Power {formatRate(shown.electricityPerKwh, shown.currency)}/kWh</>
        )}
        {shown.rentPerM2Month != null && shown.currency && (
          <>
            {' '}
            · Factory rent {formatPrice(shown.rentPerM2Month, shown.currency)}/m² a month
          </>
        )}
      </p>
    </div>
  );
}
