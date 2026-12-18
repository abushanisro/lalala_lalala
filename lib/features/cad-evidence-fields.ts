const EVIDENCE_BY_FIELD: Readonly<Record<string, string>> = {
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

export function cadEvidenceKeyFor(
  fieldName: string,
  source: string | undefined,
): string | undefined {
  if (!source || !/^CAD\b/i.test(source)) return undefined;
  return EVIDENCE_BY_FIELD[fieldName] ?? EVIDENCE_BY_FIELD[withoutUnit(fieldName)];
}

export const CAD_EVIDENCE_BY_FIELD = EVIDENCE_BY_FIELD;
