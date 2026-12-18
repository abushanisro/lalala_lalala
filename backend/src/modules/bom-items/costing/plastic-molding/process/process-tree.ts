export type IMOperationId =
  | 'material_drying'
  | 'lsr_compound_dosing'
  | 'mold_setup'
  | 'injection'
  | 'packing'
  | 'cooling'
  | 'lsr_curing'
  | 'ejection'
  | 'regrind_handling'
  | 'secondary_cure_oven'
  | 'gate_trimming'
  | 'degating'
  | 'deflashing'
  | 'side_action'
  | 'core_unscrewing'
  | 'ultrasonic_welding'
  | 'heat_staking'
  | 'insert_loading'
  | 'insert_installation'
  | 'insert_inspection'
  | 'pad_printing'
  | 'laser_marking'
  | 'assembly'
  | 'surface_treatment'
  | 'packaging'
  | 'visual_inspection'
  | 'dimensional_inspection'
  | 'weight_check'
  | 'functional_inspection'
  | 'leak_test'
  | 'cmm_inspection'
  | 'color_inspection'
  | 'material_verification';

type IMOperationLevel = 'primary' | 'secondary' | 'inspection';

interface IMOperationDef {
  id: IMOperationId;
  label: string;
  level: IMOperationLevel;
  inCycle: boolean;
}

export const IM_OPERATION_REGISTRY: Record<IMOperationId, IMOperationDef> = {
  material_drying:      { id: 'material_drying',      label: 'Material Drying',           level: 'primary',   inCycle: false },
  lsr_compound_dosing:  { id: 'lsr_compound_dosing',  label: 'LSR Compound Dosing',       level: 'primary',   inCycle: false },
  mold_setup:           { id: 'mold_setup',           label: 'Mold Setup',                level: 'primary',   inCycle: false },
  injection:            { id: 'injection',            label: 'Injection',                 level: 'primary',   inCycle: true },
  packing:              { id: 'packing',              label: 'Packing/Holding',           level: 'primary',   inCycle: true },
  cooling:              { id: 'cooling',              label: 'Cooling',                   level: 'primary',   inCycle: true },
  lsr_curing:           { id: 'lsr_curing',           label: 'LSR Curing (Thermoset)',    level: 'primary',   inCycle: true },
  ejection:             { id: 'ejection',             label: 'Ejection',                  level: 'primary',   inCycle: true },
  regrind_handling:     { id: 'regrind_handling',     label: 'Regrind Handling',          level: 'primary',   inCycle: false },
  secondary_cure_oven:  { id: 'secondary_cure_oven',  label: 'Secondary Cure Oven',       level: 'primary',   inCycle: false },
  gate_trimming:        { id: 'gate_trimming',        label: 'Gate Trimming',             level: 'secondary', inCycle: false },
  degating:             { id: 'degating',             label: 'Degating',                  level: 'secondary', inCycle: false },
  deflashing:           { id: 'deflashing',           label: 'Deflashing',                level: 'secondary', inCycle: false },
  side_action:          { id: 'side_action',          label: 'Side Action (Slide/Lifter)', level: 'secondary', inCycle: true },
  core_unscrewing:      { id: 'core_unscrewing',      label: 'Core Unscrewing',           level: 'secondary', inCycle: true },
  ultrasonic_welding:   { id: 'ultrasonic_welding',   label: 'Ultrasonic Welding',        level: 'secondary', inCycle: false },
  heat_staking:         { id: 'heat_staking',         label: 'Heat Staking',              level: 'secondary', inCycle: false },
  insert_loading:       { id: 'insert_loading',       label: 'Insert Loading (In-Mold)',  level: 'secondary', inCycle: false },
  insert_inspection:    { id: 'insert_inspection',    label: 'Insert Pull Test',          level: 'inspection', inCycle: false },
  insert_installation:  { id: 'insert_installation',  label: 'Insert Installation',       level: 'secondary', inCycle: false },
  pad_printing:         { id: 'pad_printing',         label: 'Pad Printing',              level: 'secondary', inCycle: false },
  laser_marking:        { id: 'laser_marking',        label: 'Laser Marking',             level: 'secondary', inCycle: false },
  assembly:             { id: 'assembly',             label: 'Assembly',                  level: 'secondary', inCycle: false },
  surface_treatment:    { id: 'surface_treatment',    label: 'Surface Treatment',         level: 'secondary', inCycle: false },
  packaging:            { id: 'packaging',            label: 'Packaging',                 level: 'secondary', inCycle: false },
  visual_inspection:      { id: 'visual_inspection',      label: 'Visual Inspection',      level: 'inspection', inCycle: false },
  dimensional_inspection: { id: 'dimensional_inspection', label: 'Dimensional Inspection', level: 'inspection', inCycle: false },
  weight_check:           { id: 'weight_check',           label: 'Weight Check',           level: 'inspection', inCycle: false },
  functional_inspection:  { id: 'functional_inspection',  label: 'Functional Inspection',  level: 'inspection', inCycle: false },
  leak_test:              { id: 'leak_test',              label: 'Leak Test',              level: 'inspection', inCycle: false },
  cmm_inspection:         { id: 'cmm_inspection',         label: 'CMM Inspection',         level: 'inspection', inCycle: false },
  color_inspection:       { id: 'color_inspection',       label: 'Color Inspection',       level: 'inspection', inCycle: false },
  material_verification:  { id: 'material_verification',  label: 'Material Verification',  level: 'inspection', inCycle: false },
};

export interface IMRoutedOperation {
  id: IMOperationId;
  label: string;
  level: IMOperationLevel;
  reason: string;
}

export type MoldingSubtype =
  | 'standard'
  | 'lsr'
  | 'insert'
  | 'overmold'
  | 'gas_assisted'
  | 'two_shot'
  | 'unscrewing';

export interface IMProcessTree {
  family: 'plastic_molding';
  process: 'injection_molding';
  moldingSubtype: MoldingSubtype;
  operations: IMRoutedOperation[];
  routingWarnings: string[];
  routingVersion: string;
}

const HYGROSCOPIC_RESIN_TOKENS: ReadonlySet<string> = new Set([
  'PA', 'PA6', 'PA66', 'PA12', 'NYLON', 'POLYAMIDE',
  'PC', 'POLYCARBONATE',
  'PET', 'PBT',
  'ABS',
  'PMMA', 'ACRYLIC',
  'PEI', 'ULTEM', 'PSU', 'PES',
  'TPU',
  'PEEK',
]);

const THERMOPLASTIC_TOKENS: ReadonlySet<string> = new Set([
  ...HYGROSCOPIC_RESIN_TOKENS,
  'POM', 'ACETAL', 'DELRIN',
  'PP', 'POLYPROPYLENE',
  'PE', 'HDPE', 'LDPE', 'POLYETHYLENE',
  'PS', 'POLYSTYRENE',
  'PVC',
  'PPS', 'LCP',
  'TPE', 'TPV',
  'SAN', 'ASA',
  'PETG', 'TPO', 'TPS',
  'PLASTIC', 'POLYMER', 'RESIN',
]);

function tokenizeGrade(grade: string): Set<string> {
  return new Set(
    grade
      .toUpperCase()
      .replace(/([A-Z])(\d)/g, '$1 $2')
      .replace(/(\d)([A-Z])/g, '$1 $2')
      .split(/[^A-Z0-9]+/)
      .filter(Boolean),
  );
}

const SILICONE_TOKENS: ReadonlySet<string> = new Set([
  'LSR', 'LIQUID', 'SILICONE', 'VMQ', 'PDMS', 'SILASTIC', 'MVQ', 'FVMQ', 'PVMQ',
]);

export function isSiliconeGrade(grade: string | null): boolean {
  if (!grade) return false;
  const tokens = tokenizeGrade(grade);
  for (const t of tokens) if (SILICONE_TOKENS.has(t)) return true;
  return false;
}

export function isPlasticGrade(grade: string | null): boolean {
  if (!grade) return false;
  const tokens = tokenizeGrade(grade);
  for (const t of tokens) if (THERMOPLASTIC_TOKENS.has(t)) return true;
  return false;
}

export function isHygroscopicResin(grade: string | null): boolean {
  if (!grade) return false;
  const tokens = tokenizeGrade(grade);
  for (const t of tokens) if (HYGROSCOPIC_RESIN_TOKENS.has(t)) return true;
  return false;
}
