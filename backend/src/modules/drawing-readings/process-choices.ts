import {
  offeredCostedProcessGroups,
  parseOfferedProcessGroups,
} from '../bom-items/costing/shared/core/offered-process-groups';
import {
  MACHINING_ROUTE_GROUP,
  costedProcessGroups,
  familyHintOfProcessGroup,
} from '../bom-items/costing/shared/core/part-family-process-group';

import type { ProcessChoices } from './process-options';
import type { ProcessesService } from '../processes/processes.service';

export const costedHere = (): string[] =>
  offeredCostedProcessGroups(parseOfferedProcessGroups(process.env.PROCESS_GROUPS));

export async function processChoices(
  processes: Pick<ProcessesService, 'processesByGroup'>,
  accessToken: string,
): Promise<ProcessChoices> {
  const processGroups = costedProcessGroups().filter(
    (group) =>
      group !== MACHINING_ROUTE_GROUP && familyHintOfProcessGroup(group) !== undefined,
  );
  const here = new Set(costedHere());
  let held = new Map<string, string[]>();
  try {
    held = await processes.processesByGroup(accessToken);
  } catch {
    /* by name alone */
  }
  return {
    processGroups,
    costedHere: processGroups.filter((group) => here.has(group)),
    processesOf: Object.fromEntries(
      processGroups.flatMap((group) => {
        const of = held.get(group);
        return of && of.length > 0 ? [[group, of]] : [];
      }),
    ),
  };
}
