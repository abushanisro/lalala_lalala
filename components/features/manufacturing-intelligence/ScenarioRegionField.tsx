'use client';

import { formatPrice, formatRate, type CostRegion } from '@/lib/mhr/hr-rates-display';

interface ScenarioRegionFieldProps {
  /** The regions of the staged Digital Factory. */
  regions: readonly CostRegion[];
  /** The region the part is staged to be costed in. */
  shown: CostRegion;
  onPick: (region: string) => void;
}

/**
 * The region of its Digital Factory a part is costed in (the Scenario tab, under the factory): the part's machine and labour rates are
 * that region's. Under the choice, the region itself: its cluster, power price and factory rent, the inputs its rates are worked out from.
 */
export function ScenarioRegionField({ regions, shown, onPick }: ScenarioRegionFieldProps) {
  return (
    <div className="mt-2" data-testid="scenario-region">
      <label htmlFor="scenario-region-select" className="block text-[10px] font-medium text-muted-foreground mb-1">Region</label>
      <select
        id="scenario-region-select"
        value={shown.region}
        onChange={(e) => { onPick(e.target.value); }}
        className="w-full text-xs border border-border rounded px-2 py-1 bg-background focus:outline-hidden focus:ring-1 focus:ring-primary/40"
      >
        {regions.map((r) => (
          <option key={r.region} value={r.region}>{r.name}</option>
        ))}
      </select>
      <p className="text-[10px] text-muted-foreground/60 leading-tight mt-1" data-testid="scenario-region-shown">
        <span className="font-medium text-foreground">{shown.name}</span> · {shown.cluster}
        {shown.electricityPerKwh != null && shown.currency && <> · Power {formatRate(shown.electricityPerKwh, shown.currency)}/kWh</>}
        {shown.rentPerM2Month != null && shown.currency && <> · Factory rent {formatPrice(shown.rentPerM2Month, shown.currency)}/m² a month</>}
      </p>
    </div>
  );
}
