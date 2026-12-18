import type { SourceRef } from '../../dto/cost-breakdown.dto';

export const PLASTIC_REFERENCE_PACKAGE_DOMAIN = 'plastic_reference_package';
export const COSTING_TABLES_DOMAIN = 'costing_tables';

export const PLASTIC_REFERENCE_PACKAGE_FILES = [
  'dryer-equipment-reference.csv',
  'dryer-models-reference.csv',
  'equipment-economics-reference.csv',
  'gate-sizing-reference.csv',
  'material-drying-reference.csv',
  'mold-design-reference.csv',
  'mold-steel-treatment-reference.csv',
  'quality-inspection-reference.csv',
] as const;
export type PlasticReferencePackageFile =
  (typeof PLASTIC_REFERENCE_PACKAGE_FILES)[number];

export const COSTING_TABLES = ['location_electricity_prices'] as const;

export const isServedTableDomain = (
  domain: unknown,
): domain is typeof PLASTIC_REFERENCE_PACKAGE_DOMAIN | typeof COSTING_TABLES_DOMAIN =>
  domain === PLASTIC_REFERENCE_PACKAGE_DOMAIN || domain === COSTING_TABLES_DOMAIN;

export const referencePackageRef = (
  file: PlasticReferencePackageFile,
  column: string,
  row: Record<string, string | number>,
): SourceRef => ({
  kind: 'lookup',
  domain: PLASTIC_REFERENCE_PACKAGE_DOMAIN,
  table: file,
  column,
  row,
});

export const electricityRef = (location: string): SourceRef => ({
  kind: 'lookup',
  domain: COSTING_TABLES_DOMAIN,
  table: 'location_electricity_prices',
  column: 'price_per_kwh',
  row: { location },
});
