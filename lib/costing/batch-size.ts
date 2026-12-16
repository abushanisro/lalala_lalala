/**
 * Production runs a year: a part's yearly quantity is made in this many batches. The backend's BATCHES_PER_YEAR
 * (backend/src/modules/bom-items/costing/shared/physics/costing-inputs.ts) is the one that decides a cost; this is its mirror, for
 * showing the batch before a cost exists. A test holds the two together (test/lib/costing/batch-size.test.ts).
 */
export const BATCHES_PER_YEAR = 4;

/** The batch size a cost uses when none is set: the yearly quantity over the runs a year, rounded up; one when no quantity is stated. */
export function batchSizeFor(annualVolume: number | null | undefined): number {
  return annualVolume != null && Number.isFinite(annualVolume) && annualVolume > 0 ? Math.max(1, Math.ceil(annualVolume / BATCHES_PER_YEAR)) : 1;
}
