export interface VelocityLimit {
  materialType: string;
  limitMetresPerSecond: number;
  basis: string;
  source: string;
}

export const PUBLISHED_INGATE_VELOCITY_LIMITS: readonly VelocityLimit[] = [
  {
    materialType: 'Aluminum',
    limitMetresPerSecond: 0.5,
    basis: 'surface turbulence that folds the oxide film into the metal',
    source:
      "Campbell's critical velocity for liquid aluminium, as cited by Baghani et al., Archives of Metallurgy and Materials, 2021",
  },
];

export function ingateVelocityNote(
  materialType: string | null,
  ingateMetresPerSecond: number,
  chokeMetresPerSecond: number,
): string {
  const head = `Metal enters the casting at ${ingateMetresPerSecond.toFixed(2)} m/s through the ingates (${chokeMetresPerSecond.toFixed(2)} m/s at the choke).`;
  const limit = PUBLISHED_INGATE_VELOCITY_LIMITS.find(
    (l) => l.materialType === materialType,
  );
  if (!limit)
    return `${head} No published limit is held for ${materialType ?? 'this material'}, so it is not judged.`;
  const over = ingateMetresPerSecond > limit.limitMetresPerSecond;
  return over
    ? `${head} That is above ${limit.limitMetresPerSecond} m/s (${limit.source}): ${limit.basis} is likely; larger ingates would slow it.`
    : `${head} Within ${limit.limitMetresPerSecond} m/s (${limit.source}).`;
}

export const RISER_EFFICIENCY_NOTE =
  "Riser sizing assumes natural (unsleeved) feeders that are not live, which feed 10 % of their volume (Foseco Ferrous Foundryman's Handbook, 2000, pp. 296-297 and 309-310: 33-50 % with a sleeve, 14-16 % for a live natural feeder, 10 % for other natural feeders); the modulus factor 1.2 is Foseco's and the height-to-diameter ratio 1.5 the SFSA side-riser rule. A sleeved or live feeder would be smaller.";
