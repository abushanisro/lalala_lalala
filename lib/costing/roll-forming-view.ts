import type { BOMItem, CostSummaryDto } from '@/lib/api/hooks/useBOMItems';

export type RollFormingSummary = NonNullable<CostSummaryDto['rollForming']>;
export type RollFormingTooling = NonNullable<CostSummaryDto['rollFormingTooling']>;

export const ROLL_FORMING_PROCESS_GROUP = 'Sheet Metal Roll Forming';

export function isRollFormingItem(
  item: Pick<BOMItem, 'scenarioOverrides'> | null | undefined,
): boolean {
  return item?.scenarioOverrides?.processGroup === ROLL_FORMING_PROCESS_GROUP;
}

export const ROLL_FORMING_SCENARIO_KEYS = {
  stations: 'rollFormStations',
  cutOff: 'rollFormCutOff',
  welding: 'rollFormWelding',
  toolingMultiplier: 'rollFormToolingMultiplier',
} as const;

export const ROLL_FORMING_ROUTE_OPTIONS = [
  { key: 'scissor', label: 'Scissor Cut-Off' },
  { key: 'blade', label: 'Blade Cut-Off' },
] as const;

export const ROLL_FORMING_WELDING_OPTIONS = [
  { key: 'hfi', label: 'Integrated HFI Welding' },
  { key: 'laser', label: 'Integrated Laser Welding' },
  { key: 'rotary-spot', label: 'Integrated Rotary Spot Welding' },
  { key: 'tig', label: 'Integrated TIG Welding' },
] as const;

const num = (v: unknown): number | null =>
  v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v);
const pick = <T extends readonly { key: string }[]>(
  options: T,
  v: unknown,
): T[number]['key'] | null => {
  const s = typeof v === 'string' ? v.trim().toLowerCase() : '';
  return options.find((o) => o.key === s)?.key ?? null;
};

export function rollFormingOverridesOf(
  overrides: Record<string, unknown> | null | undefined,
): {
  cutOff: string | null;
  welding: string | null;
  stations: number | null;
  toolingMultiplier: number | null;
} {
  const o = overrides ?? {};
  const stations = num(o[ROLL_FORMING_SCENARIO_KEYS.stations]);
  const multiplier = num(o[ROLL_FORMING_SCENARIO_KEYS.toolingMultiplier]);
  return {
    cutOff: pick(ROLL_FORMING_ROUTE_OPTIONS, o[ROLL_FORMING_SCENARIO_KEYS.cutOff]),
    welding: pick(ROLL_FORMING_WELDING_OPTIONS, o[ROLL_FORMING_SCENARIO_KEYS.welding]),
    stations: stations != null && stations >= 1 ? Math.round(stations) : null,
    toolingMultiplier: multiplier != null && multiplier > 0 ? multiplier : null,
  };
}

const n = (v: number) => (Math.round(v * 10) / 10).toLocaleString('en-US');

export function stationsLine(s: RollFormingSummary['stations']): string {
  const perPass = (l: RollFormingSummary['stations']['levels'][number]) =>
    l.degreesPerPass == null
      ? ''
      : ` at ${n(l.degreesPerPass)}°/pass${l.governedBy === 'flange length' && l.flangeCarriedMm != null ? ` (${n(l.flangeCarriedMm)} mm flange)` : ''}`;
  const levels = s.levels.map(
    (l) =>
      `level ${l.level}: ${l.bends} bend${l.bends === 1 ? '' : 's'} to ${n(l.maxAngleDeg)}°${perPass(l)} → ${l.passes}`,
  );
  const parts = [
    ...levels,
    ...(s.leadIn > 0 ? [`lead-in ${s.leadIn}`] : []),
    ...(s.finishing > 0 ? [`finishing ${s.finishing}`] : []),
  ];
  return `${parts.join(' · ')} = ${s.rule}`;
}

export function lineSpeedLine(l: NonNullable<RollFormingSummary['lineSpeed']>): string {
  return `${Math.round(l.mmPerS).toLocaleString('en-US')} mm/s${l.limiting ? `, set by ${l.limiting}` : ''}`;
}

export function coilLine(c: NonNullable<RollFormingSummary['coil']>): string {
  return `${Math.round(c.massKg).toLocaleString('en-US')} kg coil · ${c.partsPerCoil.toLocaleString('en-US')} parts · change ${Math.round(c.changeTimeS).toLocaleString('en-US')} s (${c.method}) → ${n(c.perPartS)} s a part`;
}

export function tubeLine(t: NonNullable<RollFormingSummary['section']['tube']>): string {
  const wall = t.wallMm != null ? ` x ${n(t.wallMm)} mm wall` : '';
  if (t.outerDiameterMm != null) return `Ø${n(t.outerDiameterMm)}${wall}`;
  const size =
    t.outerWidthMm != null && t.outerHeightMm != null
      ? `${n(t.outerWidthMm)} x ${n(t.outerHeightMm)}`
      : 'outside not measured';
  return `${size}${wall}`;
}

export function ribLines(
  groups: NonNullable<RollFormingSummary['stations']['groups']>,
): string[] {
  return groups
    .filter((g) => g.rib)
    .map((g) =>
      [
        `rib, bends ${g.firstBend + 1}-${g.lastBend + 1}`,
        ...(g.spanMm != null ? [`${n(g.spanMm)} mm span`] : []),
        ...(g.level != null ? [`formed at level ${g.level}`] : []),
      ].join(', '),
    );
}

export function sharpStripLine(
  changeMm: number | undefined,
  measuredWidthMm: number | undefined,
): string | null {
  if (changeMm == null || Math.abs(changeMm) < 0.005) return null;
  return `strip ${n(Math.abs(changeMm))} mm ${changeMm < 0 ? 'narrower' : 'wider'} for it${measuredWidthMm != null ? ` (measured ${n(measuredWidthMm)})` : ''}`;
}
