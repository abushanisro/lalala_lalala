interface LineLike {
  setups?: { count: number; basis: string } | null;
  machineClass?: string | null;
  hostMachineClass?: string | null;
  actsOnWholePart?: boolean;
}

interface MachineSetups {
  machineClass: string;
  label: string;
  setups: number;
}

export interface StepSetups {
  text: string;
  why: string;
}

const count = (n: number): string => `${String(n)} setup${n === 1 ? '' : 's'}`;

export function stepSetups(
  line: LineLike | null | undefined,
  machines: readonly MachineSetups[] | null | undefined,
): StepSetups | null {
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
