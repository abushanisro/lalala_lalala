import { MACHINING_FAMILIES, isMachiningFamily } from '../../../../../domain/part-family';

export const CAD_FAMILY_TO_PROCESS_GROUP: Readonly<Record<string, string>> = {
  sheet_metal: 'Sheet Metal',
  plastic_molded: 'Plastic Molding',
  milled: 'Machining',
  turned: 'Machining',
  mill_turn: 'Machining',
  die_cast: 'Die Casting',
  sand_cast: 'Sand Casting',
  investment_cast: 'Casting Investment',
  forged: 'Forging',
  powder_metal: 'Powder Metal',
  composite: 'Composites',
  two_model: '2-Model Machining',
  additive: 'Additive Manufacturing',
  bar_tube: 'Bar and Tube Fabrication',
  roto_blow: 'Roto & Blow Molding',
  assembly: 'Assembly',
  part_assembly: 'Part Assembly',
  pcb: 'PCB',
};

export const ASSEMBLY_FAMILY = 'assembly';

export const PART_ASSEMBLY_FAMILY = 'part_assembly';

export const PCB_FAMILY = 'pcb';

export const NO_CAD_EXTRACTOR_FAMILIES: ReadonlySet<string> = new Set([
  ASSEMBLY_FAMILY,
  PART_ASSEMBLY_FAMILY,
]);

export const INSERT_MOLDING_PROCESS_GROUP = 'Assembly Molding';

export const MULTI_SHOT_PROCESS_GROUP = 'Assembly Plastic Molding';

export const MULTI_SPINDLE_PROCESS_GROUP = 'Multi-Spindle Machining';

export const RAPID_PROTOTYPING_PROCESS_GROUP = 'Rapid Prototyping';

export const STOCK_MACHINING_PROCESS_GROUP = 'Stock Machining';

export const MACHINING_ROUTE_GROUP = 'Machining';

export function isStockMachiningProcess(
  processGroup: string | null | undefined,
): boolean {
  return (
    !processGroup ||
    processGroup === MACHINING_ROUTE_GROUP ||
    processGroup === STOCK_MACHINING_PROCESS_GROUP
  );
}

export function processOfFamily(family: string): string | undefined {
  return isMachiningFamily(family)
    ? STOCK_MACHINING_PROCESS_GROUP
    : CAD_FAMILY_TO_PROCESS_GROUP[family];
}

export const MACHINED_FAMILY_HINT = 'machined';

export function familiesAnalysedForHint(hint: string): readonly string[] {
  return hint === 'two_model' || hint === MACHINED_FAMILY_HINT
    ? MACHINING_FAMILIES
    : [hint];
}

export const CASTING_PROCESS_GROUP = 'Casting';
export const HYDROFORMING_PROCESS_GROUP = 'Sheet Metal - Hydroforming';
export const ROLL_FORMING_PROCESS_GROUP = 'Sheet Metal Roll Forming';

const COSTED_AS_FAMILIES: Readonly<Record<string, readonly string[]>> = {
  [HYDROFORMING_PROCESS_GROUP]: ['sheet_metal'],
  [ROLL_FORMING_PROCESS_GROUP]: ['sheet_metal'],
  [CASTING_PROCESS_GROUP]: ['die_cast', 'sand_cast', 'investment_cast'],
  [INSERT_MOLDING_PROCESS_GROUP]: ['plastic_molded'],
  [MULTI_SHOT_PROCESS_GROUP]: ['plastic_molded'],
  [MULTI_SPINDLE_PROCESS_GROUP]: ['turned'],
  [RAPID_PROTOTYPING_PROCESS_GROUP]: ['additive'],
  [STOCK_MACHINING_PROCESS_GROUP]: ['milled', 'turned', 'mill_turn'],
};

export function familiesOfProcessGroup(processGroup: string): string[] {
  const own = Object.keys(CAD_FAMILY_TO_PROCESS_GROUP).filter(
    (family) => CAD_FAMILY_TO_PROCESS_GROUP[family] === processGroup,
  );
  return own.length > 0 ? own : [...(COSTED_AS_FAMILIES[processGroup] ?? [])];
}

export function familyHintOfProcessGroup(
  processGroup: string | null | undefined,
): string | undefined {
  if (!processGroup) return undefined;
  const families = familiesOfProcessGroup(processGroup).filter(
    (family) => !NO_CAD_EXTRACTOR_FAMILIES.has(family),
  );
  if (families.length > 1 && families.every((family) => isMachiningFamily(family)))
    return MACHINED_FAMILY_HINT;
  return families[0];
}

export function appliedCastingFamily(appliedGroups: readonly string[]): string | null {
  return (
    (COSTED_AS_FAMILIES[CASTING_PROCESS_GROUP] ?? []).find((family) =>
      appliedGroups.includes(CAD_FAMILY_TO_PROCESS_GROUP[family]!),
    ) ?? null
  );
}

export function costedProcessGroups(): string[] {
  return [
    ...new Set([
      ...Object.values(CAD_FAMILY_TO_PROCESS_GROUP),
      ...Object.keys(COSTED_AS_FAMILIES),
    ]),
  ].sort();
}

export function processChoiceConflict(
  classification:
    { family?: string | null; geometricFamily?: string | null } | null | undefined,
): string | null {
  const chosen = classification?.family;
  const geometric = classification?.geometricFamily;
  if (!chosen || !geometric) return null;
  const chosenGroup = processOfFamily(chosen);
  const geometricGroup = processOfFamily(geometric);
  if (!chosenGroup || !geometricGroup || chosenGroup === geometricGroup) return null;
  return `This part's Process is ${chosenGroup}, but its geometry reads as ${geometricGroup} (${geometric}). Set its Process to ${geometricGroup}; reanalyzing as ${chosenGroup} will not change this.`;
}

export function scenarioProcessGroup(item: {
  scenarioOverrides?: Record<string, unknown> | null;
}): string | null {
  const group = item.scenarioOverrides?.processGroup;
  return typeof group === 'string' && group ? group : null;
}
