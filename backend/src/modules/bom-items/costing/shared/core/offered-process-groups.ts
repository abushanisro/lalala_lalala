import { CAD_FAMILY_TO_PROCESS_GROUP, costedProcessGroups, familiesOfProcessGroup } from './part-family-process-group';

/**
 * The process groups a deployment costs: PROCESS_GROUPS, comma separated, as Master Data names them ("Machining,Forging"). Unset, the
 * default, every group that has a cost model is costed. Set, a part of any other group is not costed at all: it is never priced by a
 * process this deployment does not offer, whatever its material, its shape or a stored choice says. The same setting scopes the
 * Master Data pages in the browser (lib/features/modules.ts); a name that is not a part family's group (Heat Treatment) matters only there.
 */
export type OfferedProcessGroups = ReadonlySet<string> | null;

export function parseOfferedProcessGroups(raw: string | undefined): OfferedProcessGroups {
  const names = (raw ?? '').split(',').map((name) => name.trim()).filter(Boolean);
  return names.length === 0 ? null : new Set(names);
}

const GROUP_OF_FAMILY: ReadonlyMap<string, string> = new Map(Object.entries(CAD_FAMILY_TO_PROCESS_GROUP));

/** The process group a part family belongs to (milled, turned, mill-turn: Machining); null for a name that is no family. */
export function processGroupOfFamily(family: string): string | null {
  return GROUP_OF_FAMILY.get(family) ?? null;
}

/** Whether a part family is costed here: its own process group is one the deployment names. */
export function isFamilyOffered(family: string, offered: OfferedProcessGroups): boolean {
  if (offered === null) return true;
  const group = processGroupOfFamily(family);
  return group !== null && offered.has(group);
}

/**
 * Whether a Process a part can be set to is costed here: every family it is costed as is. So Stock Machining and Multi-Spindle
 * Machining come with Machining, and the generic Casting (quoted on the cheapest casting process) needs all of its casting processes.
 */
export function isProcessGroupOffered(processGroup: string, offered: OfferedProcessGroups): boolean {
  if (offered === null) return true;
  const families = familiesOfProcessGroup(processGroup);
  return families.length > 0 && families.every((family) => isFamilyOffered(family, offered));
}

/** The Processes this deployment costs, as the Process field names them. */
export function offeredCostedProcessGroups(offered: OfferedProcessGroups): string[] {
  return costedProcessGroups().filter((group) => isProcessGroupOffered(group, offered));
}
