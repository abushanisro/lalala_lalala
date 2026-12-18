export interface SequencedStoredRow {
  opNbr?: number | null;
  machineClass?: string | null;
  operation?: string | null;
}

export interface SequencedEngineLine {
  process: string;
  machineClass?: string | null;
}

export type ProcessSequenceRow<S, L> =
  | { kind: 'stored'; item: S; opNbr: number | null }
  | { kind: 'missing'; item: L; opNbr: null };

function engineIndexOf(
  engineLines: readonly SequencedEngineLine[],
  machineClass: string | null | undefined,
  name: string | null | undefined,
): number {
  if (machineClass) {
    const byClass = engineLines.findIndex((l) => l.machineClass === machineClass);
    if (byClass >= 0) return byClass;
  }
  if (name) {
    const lowered = name.trim().toLowerCase();
    const byName = engineLines.findIndex(
      (l) => l.process.trim().toLowerCase() === lowered,
    );
    if (byName >= 0) return byName;
  }
  return -1;
}

const STORED_STRIDE = 1000;

export function sequenceProcessRows<
  S extends SequencedStoredRow,
  L extends SequencedEngineLine,
>(
  stored: readonly S[],
  missing: readonly L[],
  engineLines: readonly SequencedEngineLine[],
): ProcessSequenceRow<S, L>[] {
  const storedSorted = stored
    .map((item, i) => ({ item, i }))
    .sort((a, b) => {
      const ao = a.item.opNbr ?? null;
      const bo = b.item.opNbr ?? null;
      if (ao === null && bo === null) return a.i - b.i;
      if (ao === null) return 1;
      if (bo === null) return -1;
      return ao - bo || a.i - b.i;
    })
    .map((e) => e.item);

  const storedEngineIndex = storedSorted.map((s) =>
    engineIndexOf(engineLines, s.machineClass, s.operation),
  );

  const keyed: { key: number; tie: number; row: ProcessSequenceRow<S, L> }[] = [];

  storedSorted.forEach((item, position) => {
    keyed.push({
      key: (position + 1) * STORED_STRIDE,
      tie: keyed.length,
      row: { kind: 'stored', item, opNbr: item.opNbr ?? null },
    });
  });

  missing.forEach((item) => {
    const ei = engineIndexOf(engineLines, item.machineClass, item.process);

    if (ei < 0) {
      keyed.push({
        key: (storedSorted.length + 1) * STORED_STRIDE,
        tie: keyed.length,
        row: { kind: 'missing', item, opNbr: null },
      });
      return;
    }

    let anchor = -1;
    for (let p = 0; p < storedSorted.length; p++) {
      const sei = storedEngineIndex[p];
      if (sei !== undefined && sei >= 0 && sei < ei) anchor = p;
    }

    keyed.push({
      key: (anchor + 1) * STORED_STRIDE + (ei + 1),
      tie: keyed.length,
      row: { kind: 'missing', item, opNbr: null },
    });
  });

  return keyed.sort((a, b) => a.key - b.key || a.tie - b.tie).map((e) => e.row);
}
