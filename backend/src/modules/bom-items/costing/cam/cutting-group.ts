/**
 * The cutting-data group a part's material is milled and drilled with when NC programs are generated from its 3D model (cad-engine
 * cam/generate.py CUTTING): aluminium, steel, stainless, titanium or cast_iron. Read from the material's name and grade as entered. A
 * material none of the patterns names is cut as steel, which is an assumption: `cuttingGroupMatch` says so, and the programs warn of it.
 */
export type CuttingGroup = 'aluminium' | 'steel' | 'stainless' | 'titanium' | 'cast_iron';

const GROUPS: ReadonlyArray<[CuttingGroup, RegExp]> = [
  // Nickel alloys take the slowest group's data: no group of their own yet, and titanium's speeds are the closest.
  ['titanium', /titan|\bti[- ]?6al|\bgr(?:ade)?\.?\s?5\b|inconel|nickel alloy|hastelloy|waspaloy|nimonic|monel/i],
  ['stainless', /stainless|\bss\s?3\d\d|\b30[34]l?\b|\b316l?\b|\b17-4|\b15-5|duplex|\b410\b|\b420\b|\b431\b|\b440c?\b/i],
  ['cast_iron', /cast iron|grey iron|gray iron|ductile iron|\bsg iron|\bfg\s?\d{3}|\bgg\s?\d{2}|\bggg\s?\d{2}|en-gj[ls]|\bci\b/i],
  ['aluminium', /alumin|\bal[- ]?\d|\b[1-8]\d{3}-t\d|\b(?:2014|2024|5052|5083|6061|6063|6082|7050|7075)\b|\blm\s?\d+|\badc\s?12/i],
  // Named as a steel: the group every other material falls to is then a match, not a guess.
  ['steel', /steel|\bmild\b|\ben[- ]?\d{1,2}[a-z]?\b(?!\.)|\b(?:sae|aisi)\s?\d{4}\b|\b(?:1018|1020|1040|1045|4130|4140|4340|8620)\b|\bc[k]?\d{2}\b|\b\d{2}(?:cr|mn|ni|si|mo)[a-z0-9]*\b|\bst\s?\d{2}\b|\bs(?:235|275|355)\b|\ba36\b|\bis\s?2062\b|\be(?:250|350)\b|\b(?:p20|h13|d2|m2)\b/i],
];

export function cuttingGroupOf(...materialTexts: (string | null | undefined)[]): CuttingGroup {
  return cuttingGroupMatch(...materialTexts).group;
}

/** The group, and whether the material's name says it (`recognised`): false for no material and for a name no pattern knows. */
export function cuttingGroupMatch(...materialTexts: (string | null | undefined)[]): { group: CuttingGroup; recognised: boolean } {
  const text = materialTexts.filter((t): t is string => typeof t === 'string' && t.trim() !== '').join(' ');
  const group = GROUPS.find(([, pattern]) => pattern.test(text))?.[0];
  return { group: group ?? 'steel', recognised: group !== undefined };
}

/** The machine's top spindle speed from its record (specs.spindle_speed_rpm), or null when the record states none. */
export function maxSpindleRpm(specs: Record<string, unknown> | null | undefined): number | null {
  const v = Number(specs?.spindle_speed_rpm);
  return Number.isFinite(v) && v >= 100 ? v : null;
}

/** The machine's spindle power in kW from its record (specs.spindle_power_kw), which caps the roughing removal rate; null when it states none. */
export function spindlePowerKw(specs: Record<string, unknown> | null | undefined): number | null {
  const v = Number(specs?.spindle_power_kw);
  return Number.isFinite(v) && v >= 0.5 && v <= 500 ? v : null;
}
