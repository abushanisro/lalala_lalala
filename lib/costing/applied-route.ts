interface RouteLine {
  process: string;
  machineClass: string;
  machineName: string | null;
}

interface SavedRow {
  operation?: string | null;
  category?: string | null;
  machineClass?: string | null;
  machineName?: string | null;
}

export interface MachineDrift {
  process: string;
  applied: string;
  now: string;
}

export function routeMachineDrift(
  lines: readonly RouteLine[],
  saved: readonly SavedRow[],
): MachineDrift[] {
  const seen = new Map<string, number>();
  return saved.flatMap((row): MachineDrift[] => {
    const name = (row.category || row.operation || '').trim();
    const sameClass = lines.filter(
      (l) => row.machineClass != null && l.machineClass === row.machineClass,
    );
    const key = `${row.machineClass ?? ''}|${name}`;
    const nth = seen.get(key) ?? 0;
    seen.set(key, nth + 1);
    const named = sameClass.filter((l) => l.process === name);
    const line = sameClass.length === 1 ? sameClass[0] : (named[nth] ?? named[0]);
    return row.machineName && line?.machineName && line.machineName !== row.machineName
      ? [{ process: line.process, applied: row.machineName, now: line.machineName }]
      : [];
  });
}
