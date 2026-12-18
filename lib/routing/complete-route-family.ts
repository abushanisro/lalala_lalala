const COMPLETE_ROUTE_FAMILIES: ReadonlySet<string> = new Set([
  'plastic_molded',
  'milled',
  'turned',
  'mill_turn',
  'die_cast',
  'sand_cast',
  'investment_cast',
  'forged',
  'powder_metal',
  'composite',
  'additive',
  'bar_tube',
  'roto_blow',
  'assembly',
  'pcb',
  'part_assembly',
  'hydroforming',
  'roll_forming',
]);

export function isCompleteRouteFamily(family: string | null | undefined): boolean {
  return !!family && COMPLETE_ROUTE_FAMILIES.has(family);
}
