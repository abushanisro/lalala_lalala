export const CAD_EVIDENCE_KEYS = [
  'cut_length',
  'pierce_count',
  'bend_count',
  'bend_line_length',
  'flat_pattern_area',
  'hole_diameters',
  'wall_thickness',
  'part_volume',
  'part_surface',
  'projected_area',
  'parting_perimeter',
  'die_depth',
  'plan_length',
  'plan_width',
  'tool_area',
  'trim_length',
  'skin_area',
  'layup_height',
  'footprint_length',
  'footprint_width',
  'build_height',
  'overhang_area',
  'support_volume',
  'plate_contact_area',
  'developed_length',
  'section_area',
] as const;

export type CadEvidenceKey = (typeof CAD_EVIDENCE_KEYS)[number];

const EVIDENCE_BY_FIELD: Readonly<Record<string, CadEvidenceKey>> = {
  'Cutting Length': 'cut_length',
  'Length Of Cut': 'cut_length',
  'Burr Edge Length': 'cut_length',
  'No Of Starts': 'pierce_count',
  'No Of Bends': 'bend_count',
  'Bending Line Length': 'bend_line_length',
  'Flat Pattern Area': 'flat_pattern_area',
  'Punch Count': 'pierce_count',
  'Nibble Length': 'cut_length',
  'Tool Changes': 'hole_diameters',
  'Nominal Wall Thickness': 'wall_thickness',
  'Shot Melt Volume': 'part_volume',
  'Part Volume': 'part_volume',
};

const withoutUnit = (name: string) => name.replace(/\s*\([^)]*\)\s*$/, '').trim();

export function cadEvidenceKey(
  fieldName: string,
  source: string | undefined,
): CadEvidenceKey | undefined {
  if (!source || !/^CAD\b/i.test(source)) return undefined;
  return EVIDENCE_BY_FIELD[fieldName] ?? EVIDENCE_BY_FIELD[withoutUnit(fieldName)];
}
