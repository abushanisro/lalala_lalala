import type { CostSummaryDto } from '../../dto/cost-breakdown.dto';
import { findRouteDataGaps, unpricedReason } from '../shared/core/engine-kernel';
import { CAD_FAMILY_TO_PROCESS_GROUP } from '../shared/core/part-family-process-group';

export interface CastingFamilyOption {
  family: string;
  process: string;
  costed: boolean;
  total: number | null;
  detail: string | null;
}

type Priced = Pick<
  CostSummaryDto,
  | 'processLines'
  | 'totalCost'
  | 'dieCastingProcess'
  | 'dieTooling'
  | 'coreboxTooling'
  | 'patternTooling'
  | 'usdToDisplayRate'
  | 'scenarioReady'
  | 'missingInputs'
> &
  Partial<Pick<CostSummaryDto, 'warnings'>>;

export function castingFamilyOption(
  family: string,
  summary: Priced,
): CastingFamilyOption {
  const process = CAD_FAMILY_TO_PROCESS_GROUP[family] ?? family;
  const gap = findRouteDataGaps(summary.processLines)[0];
  const die = summary.dieCastingProcess;
  const infeasible =
    die?.chosenBy === 'none_feasible'
      ? die.options.map((o) => `${o.process}: ${o.detail}`).join('; ')
      : null;
  const detail =
    unpricedReason(summary) ??
    infeasible ??
    (gap
      ? `${gap.process}: ${gap.reason}`
      : summary.processLines.length === 0
        ? 'no step was costed'
        : null);
  if (detail) return { family, process, costed: false, total: null, detail };
  const toolingUsd =
    (summary.dieTooling?.perPartUsd ?? 0) +
    (summary.coreboxTooling?.perPartUsd ?? 0) +
    (summary.patternTooling?.perPartUsd ?? 0);
  return {
    family,
    process,
    costed: true,
    total: summary.totalCost + toolingUsd * (summary.usdToDisplayRate ?? 1),
    detail: null,
  };
}

const money = (n: number) => (Math.round(n * 100) / 100).toFixed(2);

export function chooseCastingFamily(options: readonly CastingFamilyOption[]): {
  chosen: CastingFamilyOption;
  note: string;
} {
  const costed = options.filter((o) => o.costed);
  const said = (o: CastingFamilyOption) =>
    o.costed
      ? `${o.process} ${money(o.total!)}`
      : `${o.process} could not be priced (${o.detail})`;
  if (costed.length === 0) {
    return {
      chosen: options[0]!,
      note: `Casting: no casting process could be fully costed for this part. ${options.map(said).join('; ')}.`,
    };
  }
  const chosen = costed.reduce((best, o) => (o.total! < best.total! ? o : best));
  const others = options.filter((o) => o !== chosen);
  return {
    chosen,
    note: `Casting: ${chosen.process} is quoted, the cheapest casting process that is fully costed (piece cost + tooling per part, ${money(chosen.total!)}).${others.length ? ` ${others.map(said).join('; ')}.` : ''}`,
  };
}
