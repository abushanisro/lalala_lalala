import type { CostSummaryDto } from '@/lib/api/hooks/useBOMItems';

export type AdditiveSummary = NonNullable<CostSummaryDto['additive']>;

export const ADDITIVE_SCENARIO_KEYS = {
  route: 'additiveRoute',
  buildDirection: 'additiveBuildDirection',
} as const;

export const BUILD_DIRECTIONS = ['+z', '-z', '+x', '-x', '+y', '-y'] as const;

export function buildDirectionOf(
  overrides: Record<string, unknown> | null | undefined,
): string | null {
  const v = overrides?.[ADDITIVE_SCENARIO_KEYS.buildDirection];
  return typeof v === 'string' && (BUILD_DIRECTIONS as readonly string[]).includes(v)
    ? v
    : null;
}

const RAPID_PROTOTYPING = 'Rapid Prototyping';

export function additiveSectionTitle(
  additive: AdditiveSummary | null | undefined,
  processGroup: unknown,
): string {
  return (
    additive?.processGroup ??
    (processGroup === RAPID_PROTOTYPING ? RAPID_PROTOTYPING : 'Additive Manufacturing')
  );
}

export function cleaningSizeLabel(
  f: Pick<AdditiveSummary['cleaning'][number], 'measure' | 'size'>,
): string {
  return f.measure === 'diameter'
    ? `Ø ${Math.round(f.size * 10) / 10} mm`
    : `${Math.round(f.size).toLocaleString('en-US')} mm³`;
}

export function directionLabel(axis: string): string {
  const sign = axis.startsWith('-') ? 'down' : 'up';
  return `${axis} (${axis.slice(1).toUpperCase()} ${sign})`;
}
