import { sumRuns } from './machining-trace';
import {
  isLatheMilledFeatureType,
  type LatheMilledFeatureType,
} from '../capability/live-tooling';

import type { FeatureOp } from '../../../dto/cost-breakdown.dto';
import type { CalcRun } from '../calculators/machining-calculator';
import type { OperationLine } from '../operation/operation-sequencer';

export type LatheMillingOp = OperationLine & { cadFeatureType: LatheMilledFeatureType };

export function latheMillingOps(ops: readonly OperationLine[]): LatheMillingOp[] {
  return ops.filter((o): o is LatheMillingOp =>
    isLatheMilledFeatureType(o.cadFeatureType),
  );
}

export interface LatheMillingLine {
  operation: string;
  run: CalcRun;
  rows: FeatureOp[];
}

function runOf(op: LatheMillingOp): CalcRun {
  return {
    sec: op.missing ? null : op.timeSec,
    trace: op.trace ?? [],
    missing: op.missing ? [op.missing] : [],
    calculatorId: op.calculator?.id ?? null,
    calculatorVersion: op.calculator?.version ?? null,
    lookups: op.calculator?.lookups ?? {},
  };
}

function featureLabels(ops: readonly LatheMillingOp[]): string[] {
  const seen = new Map<string, number>();
  return ops.map((op) => {
    const nth = (seen.get(op.cadFeatureType) ?? 0) + 1;
    seen.set(op.cadFeatureType, nth);
    return ops.filter((o) => o.cadFeatureType === op.cadFeatureType).length > 1
      ? `${op.cadFeatureType} ${nth}`
      : op.cadFeatureType;
  });
}

function rowOf(op: LatheMillingOp, label: string): FeatureOp {
  const count = op.count ?? 1;
  return {
    name: `${op.name} // ${label}${count > 1 ? ` ×${count}` : ''}`,
    timeSec: op.missing ? 0 : op.timeSec,
    featureType: op.cadFeatureType,
    count,
    ...(op.featureIds?.length ? { featureIds: [...op.featureIds] } : {}),
    ...(op.faceIds?.length ? { faceIds: [...op.faceIds] } : {}),
  };
}

function byOperationName(
  ops: readonly LatheMillingOp[] | null | undefined,
): [string, LatheMillingOp[]][] {
  const byOperation = new Map<string, LatheMillingOp[]>();
  for (const op of ops ?? [])
    byOperation.set(op.name, [...(byOperation.get(op.name) ?? []), op]);
  return [...byOperation];
}

export function milledFeatureRows(
  ops: readonly LatheMillingOp[] | null | undefined,
): FeatureOp[] {
  return byOperationName(ops).flatMap(([, group]) => {
    const labels = featureLabels(group);
    return group.map((op, i) => rowOf(op, labels[i]));
  });
}

export function latheMillingLines(
  ops: readonly LatheMillingOp[] | null | undefined,
): LatheMillingLine[] {
  return byOperationName(ops)
    .map(([operation, group]): LatheMillingLine => {
      const labels = featureLabels(group);
      return {
        operation,
        run: sumRuns(
          group.map((op, i) => ({ label: labels[i], run: runOf(op) })),
          `${operation} cycle time`,
        ),
        rows: group.flatMap((op, i) =>
          op.timeSec > 0 && !op.missing ? [rowOf(op, labels[i])] : [],
        ),
      };
    })
    .filter((line) => (line.run.sec ?? 0) > 0 || line.run.missing.length > 0);
}
