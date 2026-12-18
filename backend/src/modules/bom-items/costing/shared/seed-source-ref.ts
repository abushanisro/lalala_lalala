import type { CadEvidenceKey } from './cad-evidence';
import type { SourceRef } from '../../dto/cost-breakdown.dto';

export function sourceRefOfSeed(
  named: SourceRef | undefined,
  evidence: CadEvidenceKey | undefined,
): SourceRef | undefined {
  if (named) return named;
  return evidence ? { kind: 'cad', evidence } : undefined;
}
