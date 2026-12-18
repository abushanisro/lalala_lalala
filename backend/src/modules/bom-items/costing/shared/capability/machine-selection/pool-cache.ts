import type { MachineCandidate } from '../../../../dto/machine-selection.dto';

const TTL_MS = 60_000;
const MAX_ENTRIES = 32;

interface PoolEntry {
  at: number;
  candidates: MachineCandidate[];
}

const pools = new Map<string, PoolEntry>();

function machinePoolKey(location: string): string {
  return location;
}

export function getCachedMachinePool(location: string): MachineCandidate[] | null {
  const key = machinePoolKey(location);
  const entry = pools.get(key);
  if (!entry) return null;
  if (Date.now() - entry.at > TTL_MS) {
    pools.delete(key);
    return null;
  }
  return entry.candidates;
}

export function setCachedMachinePool(
  location: string,
  candidates: MachineCandidate[],
): void {
  if (candidates.length === 0) return;
  if (pools.size >= MAX_ENTRIES) {
    const oldest = pools.keys().next().value;
    if (oldest !== undefined) pools.delete(oldest);
  }
  pools.set(machinePoolKey(location), { at: Date.now(), candidates });
}

export function invalidateMachinePools(location?: string): void {
  if (location) pools.delete(machinePoolKey(location));
  else pools.clear();
}
