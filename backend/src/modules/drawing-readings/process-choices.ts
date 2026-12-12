import { offeredCostedProcessGroups, parseOfferedProcessGroups } from '../bom-items/costing/shared/core/offered-process-groups';
import { MACHINING_ROUTE_GROUP, costedProcessGroups, familyHintOfProcessGroup } from '../bom-items/costing/shared/core/part-family-process-group';

import type { ProcessChoices } from './process-options';
import type { ProcessesService } from '../processes/processes.service';

/** The Processes this installation costs (PROCESS_GROUPS; unset, every Process that has a cost engine), as the Process field names them. */
export const costedHere = (): string[] => offeredCostedProcessGroups(parseOfferedProcessGroups(process.env.PROCESS_GROUPS));

/**
 * The processes a suggestion may name: every process the platform has a cost engine for that makes one part (an assembly's own work
 * is not a way of making a part; the Machining group is Stock Machining's route, MACHINING_ROUTE_GROUP), each with the processes it holds in the
 * organization's catalogue, and which of them this installation costs. A process it does not cost may still be suggested: the person is shown it as not available here. The catalogue
 * is a help to the reasoning: when it cannot be read the processes are given by name alone.
 */
export async function processChoices(processes: Pick<ProcessesService, 'processesByGroup'>, accessToken: string): Promise<ProcessChoices> {
  const processGroups = costedProcessGroups().filter(group => group !== MACHINING_ROUTE_GROUP && familyHintOfProcessGroup(group) !== undefined);
  const here = new Set(costedHere());
  let held = new Map<string, string[]>();
  try { held = await processes.processesByGroup(accessToken); } catch { /* by name alone */ }
  return {
    processGroups, costedHere: processGroups.filter(group => here.has(group)),
    processesOf: Object.fromEntries(processGroups.flatMap(group => { const of = held.get(group); return of && of.length > 0 ? [[group, of]] : []; })),
  };
}
