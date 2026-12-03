/**
 * How many times the part is held for one step of a machined route, as the Manufacturing Process tree shows it beside the step.
 *
 * The cost engine says it: a line states its own setups where its features say how they are reached (ProcessLine.setups: the clampings on
 * a mill, the ends worked on a lathe), and the route states each machine's setups for the whole part (setupsByMachine). A step whose
 * line has no count of its own (a turned diameter, an edge) is shown within its machine's setups, and says so: nothing is worked out here.
 *
 * Pure: read from the cost summary's own fields.
 */

interface LineLike {
  setups?: { count: number; basis: string } | null;
  machineClass?: string | null;
  hostMachineClass?: string | null;
  /** A step that works on the whole part (the part's setup itself, a rechuck): it is a setup, not work done in one. */
  actsOnWholePart?: boolean;
}

interface MachineSetups { machineClass: string; label: string; setups: number }

export interface StepSetups {
  /** What stands beside the step: "2 setups", or "up to 2 setups" when only its machine's count is known. */
  text: string;
  /** Why, for the row's tooltip and the step's details. */
  why: string;
}

const count = (n: number): string => `${String(n)} setup${n === 1 ? '' : 's'}`;

/** A step's setups, or null when the engine states none for it (a step on another station, a route with no setups on file). */
export function stepSetups(line: LineLike | null | undefined, machines: readonly MachineSetups[] | null | undefined): StepSetups | null {
  if (!line) return null;
  if (line.setups && Number.isFinite(line.setups.count) && line.setups.count > 0) {
    return { text: count(line.setups.count), why: line.setups.basis };
  }
  if (line.actsOnWholePart) return null;
  const machineClass = line.hostMachineClass ?? line.machineClass;
  const machine = (machines ?? []).find((m) => m.machineClass === machineClass);
  if (!machine || !Number.isFinite(machine.setups) || machine.setups <= 0) return null;
  return {
    text: `up to ${count(machine.setups)}`,
    why: `The ${machine.label} holds the part ${machine.setups === 1 ? 'once' : `${String(machine.setups)} times`} for all of its work. This step's features do not say how they are reached, so its own share of those setups is not split out.`,
  };
}
