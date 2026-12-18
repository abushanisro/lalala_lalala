import type { ValidationState } from './formula-registry';
import type { QuoteValidation } from './quote-validation';

export const CALCULATION_SNAPSHOT_SCHEMA = 'plastic_calc_snapshot_v1';

export interface CalculationSnapshot {
  schema: typeof CALCULATION_SNAPSHOT_SCHEMA;
  referenceData: { sourceVersion: string; fingerprint: string };
  engineVersion: string;
  engineBuild?: { codeHash: string; files: number };
  formulas: Array<{ id: string; version: number; state: ValidationState }>;
  calculators?: Array<{ name: string; version: number | null; fingerprint: string }>;
  state: ValidationState;
  complete: boolean;
  unsupported: string[];
  inputs: Record<string, unknown>;
}

export function replayableInputs(
  input: Record<string, unknown>,
): Record<string, unknown> {
  const {
    plasticReference: _ref,
    plasticReferenceMissing: _missing,
    calculators: _calculators,
    mhrRate,
    ...rest
  } = input as {
    plasticReference?: unknown;
    plasticReferenceMissing?: unknown;
    calculators?: unknown;
    mhrRate?: Record<string, unknown>;
  } & Record<string, unknown>;
  const { selection: _selection, ...rate } = mhrRate ?? {};
  return JSON.parse(
    JSON.stringify({ ...rest, ...(mhrRate ? { mhrRate: rate } : {}) }),
  ) as Record<string, unknown>;
}

export function buildCalculationSnapshot(
  validation: QuoteValidation,
  reference: { sourceVersion: string; datasetFingerprint: string },
  engineVersion: string,
  engineBuild: { codeHash: string; files: number },
  inputs: Record<string, unknown>,
  calculators: ReadonlyArray<{
    name: string;
    version: number | null;
    fingerprint: string;
  }> = [],
): CalculationSnapshot {
  return {
    schema: CALCULATION_SNAPSHOT_SCHEMA,
    referenceData: {
      sourceVersion: reference.sourceVersion,
      fingerprint: reference.datasetFingerprint,
    },
    engineVersion,
    engineBuild: { codeHash: engineBuild.codeHash, files: engineBuild.files },
    formulas: validation.formulas.map((f) => ({
      id: f.id,
      version: f.version,
      state: f.state,
    })),
    ...(calculators.length > 0
      ? {
          calculators: calculators.map((c) => ({
            name: c.name,
            version: c.version,
            fingerprint: c.fingerprint,
          })),
        }
      : {}),
    state: validation.state,
    complete: validation.complete,
    unsupported: validation.unsupported.map((u) => u.id),
    inputs: replayableInputs(inputs),
  };
}

export function snapshotDrift(
  saved: CalculationSnapshot,
  current: { referenceFingerprint: string; formulaVersions: ReadonlyMap<string, number> },
): { reproducible: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (saved.referenceData.fingerprint !== current.referenceFingerprint)
    reasons.push('the reference data has changed since this calculation');
  for (const f of saved.formulas) {
    const now = current.formulaVersions.get(f.id);
    if (now === undefined) reasons.push(`${f.id} is no longer in the formula registry`);
    else if (now !== f.version)
      reasons.push(
        `${f.id} is now version ${now} (calculated with version ${f.version})`,
      );
  }
  return { reproducible: reasons.length === 0, reasons };
}
