import {
  CAD_FAMILY_TO_PROCESS_GROUP,
  costedProcessGroups,
  familiesOfProcessGroup,
} from './part-family-process-group';

export type OfferedProcessGroups = ReadonlySet<string> | null;

export function parseOfferedProcessGroups(raw: string | undefined): OfferedProcessGroups {
  const names = (raw ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  return names.length === 0 ? null : new Set(names);
}

const GROUP_OF_FAMILY: ReadonlyMap<string, string> = new Map(
  Object.entries(CAD_FAMILY_TO_PROCESS_GROUP),
);

export function processGroupOfFamily(family: string): string | null {
  return GROUP_OF_FAMILY.get(family) ?? null;
}

export function isFamilyOffered(family: string, offered: OfferedProcessGroups): boolean {
  if (offered === null) return true;
  const group = processGroupOfFamily(family);
  return group !== null && offered.has(group);
}

export function isProcessGroupOffered(
  processGroup: string,
  offered: OfferedProcessGroups,
): boolean {
  if (offered === null) return true;
  const families = familiesOfProcessGroup(processGroup);
  return (
    families.length > 0 && families.every((family) => isFamilyOffered(family, offered))
  );
}

export function offeredCostedProcessGroups(offered: OfferedProcessGroups): string[] {
  return costedProcessGroups().filter((group) => isProcessGroupOffered(group, offered));
}
