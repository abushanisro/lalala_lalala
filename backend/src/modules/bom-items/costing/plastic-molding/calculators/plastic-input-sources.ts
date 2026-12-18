import type { SourceRef } from '../../../dto/cost-breakdown.dto';
import {
  PLASTIC_REFERENCE_DOMAIN as PLASTIC_DOMAIN,
  SECONDARY_PROCESS_DOMAIN as SECONDARY_DOMAIN,
} from '../plastic-reference';

export interface MaterialRecord {
  id: string;
  name: string;
  columns?: { densityKgM3?: string | null };
}

export interface MachineRecord {
  id: string;
  name: string;
  machineClass: string;
  location: string | null;
}

export const plasticVariable = (name: string): SourceRef => ({
  kind: 'variable',
  domain: PLASTIC_DOMAIN,
  name,
});
export const secondaryVariable = (name: string): SourceRef => ({
  kind: 'variable',
  domain: SECONDARY_DOMAIN,
  name,
});

export const plasticLookup = (
  table: string,
  column: string,
  row: Record<string, string | number> | null,
): SourceRef => ({ kind: 'lookup', domain: PLASTIC_DOMAIN, table, column, row });

export const materialColumn = (
  m: MaterialRecord | null | undefined,
  column: string,
): SourceRef | undefined =>
  m ? { kind: 'material', materialId: m.id, materialName: m.name, column } : undefined;

export const machineColumn = (
  m: MachineRecord | null | undefined,
  column: string,
): SourceRef | undefined =>
  m
    ? {
        kind: 'machine',
        machineId: m.id,
        machineName: m.name,
        machineClass: m.machineClass,
        location: m.location,
        column,
      }
    : undefined;

export const withRef = <T extends object>(
  seed: T,
  ref: SourceRef | undefined,
): T & { ref?: SourceRef } => (ref ? { ...seed, ref } : seed);
