export type StaleInputKey = 'batchSize' | 'location';

export function findStaleInputKeys(
  persisted: { batchSize?: number | null; location?: string | null },
  effective: { batchSize: number; location: string | null },
): StaleInputKey[] {
  const stale: StaleInputKey[] = [];

  const persistedBatch = Number(persisted.batchSize);
  if (
    Number.isFinite(persistedBatch) &&
    persistedBatch >= 1 &&
    Math.floor(persistedBatch) !== effective.batchSize
  ) {
    stale.push('batchSize');
  }

  const persistedLocation =
    typeof persisted.location === 'string' ? persisted.location.trim() : '';
  if (
    persistedLocation.length > 0 &&
    effective.location !== null &&
    persistedLocation !== effective.location
  ) {
    stale.push('location');
  }

  return stale;
}

export interface StoredProcessRow {
  id?: string;
  machineClass?: string | null;
  machineName?: string | null;
  mhrId?: string | null;
  machineRate?: number | null;
  laborRate?: number | null;
  setupTime?: number | null;
  setupManning?: number | null;
  batchSize?: number | null;
  location?: string | null;
  cycleTime?: number | null;
  chargeBasis?: 'time' | 'per_part' | null;
  totalCostPerPart?: number | null;
  otherCostPerPart?: number | null;
  cyclePhases?: { name: string; seconds: number }[] | null;
  heads?: number | null;
  partsPerCycle?: number | null;
  scrap?: number | null;
  operation?: string | null;
  category?: string | null;
}

export interface EngineLineLite {
  machineClass?: string | null;
  process?: string | null;
  cycleTimeMin: number;
  otherCostPerPartUsd?: number;
  machineSelection?: {
    overridden?: boolean;
    balanced?: {
      candidate?: { hourlyRate: number; machineName?: string | null } | null;
    } | null;
  } | null;
}

export type LiveCandidateOf<L extends EngineLineLite> = NonNullable<
  NonNullable<NonNullable<L['machineSelection']>['balanced']>['candidate']
> | null;

export interface ResolvedStoredLine<
  L extends EngineLineLite = EngineLineLite,
  R extends StoredProcessRow = StoredProcessRow,
> {
  row: R;
  matchedEngineLine: L | null;
  hasSavedMachine: boolean;
  liveMachineName: string | null;
  liveCandidate: LiveCandidateOf<L>;

  machineRate: number;
  laborRate: number;
  setupMin: number;
  setupManning: number;
  cycleSec: number;
  heads: number;
  partsPerCycle: number;
  scrap: number;

  batchSize: number;
  persistedBatchSize: number | null;

  setupPerPart: number;
  cyclePerPart: number;
  otherPerPart: number;
  totalPerPart: number;

  staleInputKeys: StaleInputKey[];
}

export interface EffectiveCostingInputs {
  batchSize: number;
  location: string | null;
}

function num(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function resolveStoredProcessLines<
  L extends EngineLineLite,
  R extends StoredProcessRow,
>(
  rows: readonly R[],
  engineLines: readonly L[],
  effective: EffectiveCostingInputs,
): ResolvedStoredLine<L, R>[] {
  const batchSize = Math.max(num(effective.batchSize, 1), 1);
  const opKey = (
    machineClass: string | null | undefined,
    operation: string | null | undefined,
  ) => `${machineClass ?? ''}|${(operation ?? '').trim().toLowerCase()}`;
  const seen = new Map<string, number>();
  const nthOfKey = rows.map((row) => {
    const key = opKey(row.machineClass, row.category || row.operation);
    const n = seen.get(key) ?? 0;
    seen.set(key, n + 1);
    return n;
  });

  return rows.map((row, rowIndex) => {
    const classMatches = engineLines.filter(
      (l) => l.machineClass && row.machineClass && l.machineClass === row.machineClass,
    );
    const rowOperation = (row.category || row.operation || '').trim().toLowerCase();
    const sameOperation = rowOperation
      ? classMatches.filter(
          (l) => (l.process ?? '').trim().toLowerCase() === rowOperation,
        )
      : [];
    const matchedEngineLine =
      (sameOperation.length > 0
        ? (sameOperation[nthOfKey[rowIndex] ?? 0] ?? sameOperation[0])
        : undefined) ??
      (classMatches.length === 1 ? classMatches[0] : undefined) ??
      null;

    const liveCycleSec = matchedEngineLine ? matchedEngineLine.cycleTimeMin * 60 : null;
    const hasSavedMachine = Boolean(row.mhrId) || Boolean(row.machineName);
    const liveCandidate =
      !hasSavedMachine && !matchedEngineLine?.machineSelection?.overridden
        ? (matchedEngineLine?.machineSelection?.balanced?.candidate ?? null)
        : null;

    const machineRate = hasSavedMachine
      ? num(row.machineRate)
      : liveCandidate
        ? num(liveCandidate.hourlyRate)
        : num(row.machineRate);
    const laborRate = num(row.laborRate);
    const setupMin = num(row.setupTime);
    const crew = (v: unknown) => (v == null || v === '' ? 1 : Math.max(num(v, 1), 0));
    const setupManning = crew(row.setupManning);
    const cycleSec = liveCycleSec ?? num(row.cycleTime);
    const heads = crew(row.heads);
    const partsPerCycle = Math.max(num(row.partsPerCycle, 1), 1);
    const scrap = num(row.scrap);

    const perPartCharge = row.chargeBasis === 'per_part';
    const setupPerPart = perPartCharge
      ? 0
      : ((setupMin / 60) * (machineRate + laborRate * setupManning)) / batchSize;
    const cyclePerPart = perPartCharge
      ? num(row.totalCostPerPart)
      : ((cycleSec / 3600) * (machineRate + laborRate * heads)) / partsPerCycle;

    const otherPerPart = perPartCharge
      ? 0
      : matchedEngineLine
        ? num(matchedEngineLine.otherCostPerPartUsd)
        : num(row.otherCostPerPart);

    const persistedBatchSize =
      Number.isFinite(Number(row.batchSize)) && Number(row.batchSize) >= 1
        ? Math.floor(Number(row.batchSize))
        : null;

    return {
      row,
      matchedEngineLine,
      hasSavedMachine,
      liveMachineName: hasSavedMachine ? null : (liveCandidate?.machineName ?? null),
      liveCandidate: liveCandidate ?? null,
      machineRate,
      laborRate,
      setupMin,
      setupManning,
      cycleSec,
      heads,
      partsPerCycle,
      scrap,
      batchSize,
      persistedBatchSize,
      setupPerPart,
      cyclePerPart,
      otherPerPart,
      totalPerPart: (setupPerPart + cyclePerPart + otherPerPart) * (1 + scrap / 100),
      staleInputKeys: findStaleInputKeys(
        { batchSize: row.batchSize ?? null, location: row.location ?? null },
        { batchSize, location: effective.location },
      ),
    };
  });
}

export function totalStoredProcessCost(lines: readonly ResolvedStoredLine[]): number {
  return lines.reduce((sum, l) => sum + l.totalPerPart, 0);
}

export type ProcessTotalSource = 'none' | 'stored' | 'engine';

const UNREPAIRABLE_INPUT_KEYS: readonly StaleInputKey[] = ['location'];

export interface ProcessTotalSelection {
  total: number;
  source: ProcessTotalSource;
  staleInputKeys: StaleInputKey[];
  blockingInputKeys: StaleInputKey[];
}

export function isMaterialSettled(
  materialRecords: number,
  summary: { materialOfParts?: boolean } | null | undefined,
): boolean {
  return materialRecords > 0 || summary?.materialOfParts === true;
}

export function selectProcessTotal(args: {
  hasStoredMaterial: boolean;
  storedLines: readonly ResolvedStoredLine[];
  engineTotalProcess: number;
}): ProcessTotalSelection {
  const { hasStoredMaterial, storedLines, engineTotalProcess } = args;

  if (!hasStoredMaterial) {
    return { total: 0, source: 'none', staleInputKeys: [], blockingInputKeys: [] };
  }
  // No applied route -> no process cost. This used to fall through to the live
  if (storedLines.length === 0) {
    return { total: 0, source: 'none', staleInputKeys: [], blockingInputKeys: [] };
  }

  const staleInputKeys = [...new Set(storedLines.flatMap((l) => l.staleInputKeys))];
  const blockingInputKeys = staleInputKeys.filter((k) =>
    UNREPAIRABLE_INPUT_KEYS.includes(k),
  );

  if (blockingInputKeys.length > 0) {
    return {
      total: engineTotalProcess,
      source: 'engine',
      staleInputKeys,
      blockingInputKeys,
    };
  }

  return {
    total: totalStoredProcessCost(storedLines),
    source: 'stored',
    staleInputKeys,
    blockingInputKeys: [],
  };
}
