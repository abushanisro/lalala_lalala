import type {
  DieCastingProcessChoiceDto,
  DieCastingProcessOptionDto,
} from '../../dto/cost-breakdown.dto';
import { GDC_PROCESS } from './gdc-engine';
import { HPDC_PROCESS } from './hpdc-engine';

export const DIE_CASTING_PROCESSES = [HPDC_PROCESS, GDC_PROCESS] as const;

export function dieCastingRouteId(process: string): string {
  return `die-casting-${process.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
}

export function chooseDieCastingProcess(
  options: readonly DieCastingProcessOptionDto[],
  override: string | null,
): DieCastingProcessChoiceDto {
  if (options.length === 0)
    throw new Error('chooseDieCastingProcess: no process options');
  const costed = options.filter((o) => o.pieceCost != null);
  const basis: DieCastingProcessChoiceDto['basis'] =
    costed.length > 0 && costed.every((o) => o.toolingPerPart != null)
      ? 'piece_and_tooling'
      : 'piece_only';
  const opts = options.map((o) => ({
    ...o,
    total:
      o.pieceCost == null
        ? null
        : basis === 'piece_and_tooling'
          ? o.pieceCost + o.toolingPerPart!
          : o.pieceCost,
  }));
  if (override && opts.some((o) => o.process === override)) {
    return { chosen: override, chosenBy: 'user', basis, options: opts };
  }
  const eligible = opts
    .filter((o) => o.feasible !== false && o.total != null)
    .sort((a, b) => a.total! - b.total!);
  if (eligible.length > 0)
    return { chosen: eligible[0]!.process, chosenBy: 'auto', basis, options: opts };
  return { chosen: opts[0]!.process, chosenBy: 'none_feasible', basis, options: opts };
}

export function resolveScenarioDieCastingProcess(
  scenarioOverrides: Record<string, unknown> | null | undefined,
  processes: readonly string[],
): string | null {
  const raw = scenarioOverrides?.['dieCastingProcess'];
  return typeof raw === 'string' && processes.includes(raw) ? raw : null;
}
