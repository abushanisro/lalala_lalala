import {
  isNoCostFeature,
  lineDataGap,
  unpricedReason,
  type RouteDataGapLine,
} from './engine-kernel';

export interface CostGapSource {
  processLines?:
    | readonly (RouteDataGapLine & {
        rateSource?: string | null;
        operation?: string | null;
      })[]
    | undefined;
  uncostedOperations?: readonly string[] | undefined;
  uncostedReasons?: Readonly<Record<string, string>> | undefined;
  materialGrade?: string | null | undefined;
  materialCost?: number | null | undefined;
  materialSource?: string | null | undefined;
  scenarioReady?: boolean | undefined;
  missingInputs?: readonly string[] | undefined;
  warnings?: readonly string[] | undefined;
}

const UNNAMED_GRADES = new Set(['', 'unknown', 'not specified', 'none']);

export function costGapsOf(quote: CostGapSource): string[] {
  const gaps: string[] = [];
  const named = new Set<string>();
  const add = (text: string, process?: string) => {
    if (process) named.add(process);
    if (!gaps.includes(text)) gaps.push(text);
  };

  if (quote.scenarioReady === false && (quote.missingInputs?.length ?? 0) > 0) {
    const reason = unpricedReason({
      scenarioReady: false,
      missingInputs: quote.missingInputs ?? [],
    });
    if (reason) add(`Not priced: ${reason}.`);
  }

  if (
    quote.materialSource === 'default' &&
    !((quote.materialCost ?? 0) > 0) &&
    quote.scenarioReady !== false
  ) {
    const grade = (quote.materialGrade ?? '').trim();
    add(
      UNNAMED_GRADES.has(grade.toLowerCase())
        ? 'Material not costed: the part has no material grade.'
        : `Material not costed: "${grade}" has no price on file.`,
    );
  }

  for (const line of quote.processLines ?? []) {
    if (isNoCostFeature(line)) {
      const why = (line.operation ?? '').trim();
      add(`Not costed: ${why || 'an operation of the route'}.`);
      continue;
    }
    const gap = lineDataGap(line);
    if (gap) add(`${gap.process} not costed: ${gap.reason}.`, gap.process);
  }

  for (const op of quote.uncostedOperations ?? []) {
    const why = quote.uncostedReasons?.[op];
    if (!named.has(op)) add(why ? `${op} not costed: ${why}.` : `${op} not costed.`, op);
  }
  return gaps.map((g) => g.replace(/\.\.$/, '.'));
}

export function unmeasuredFeaturesGap(drawingMeasure: unknown): string | null {
  const listed = (drawingMeasure as { unmeasured?: unknown } | null | undefined)
    ?.unmeasured;
  const all = (Array.isArray(listed) ? listed : []).filter(
    (u): u is { feature: string; upToMm3: number | null } =>
      typeof u?.feature === 'string',
  );
  const sized = all
    .filter(
      (u): u is { feature: string; upToMm3: number } =>
        typeof u.upToMm3 === 'number' && u.upToMm3 > 0,
    )
    .sort((a, b) => b.upToMm3 - a.upToMm3);
  const first = all[0];
  if (!first) return null;
  const nameOf = (feature: string): string => feature.replace(/^(A|An|\d+) /, '').trim();
  const largest = sized[0];
  const bound = largest
    ? ` (up to ${Math.round(largest.upToMm3 / 1000).toLocaleString('en-US')} cm³)`
    : '';
  if (all.length === 1) {
    return largest
      ? `Not in the cost: the ${nameOf(largest.feature)}, which the drawing's reading gives no depth for${bound}.`
      : `Not in the cost: the ${nameOf(first.feature)}, which the drawing's reading does not size.`;
  }
  if (!largest)
    return `Not in the cost: ${all.length} features the drawing's reading does not size.`;
  return sized.length === all.length
    ? `Not in the cost: ${all.length} features the drawing's reading gives no depth for; the largest is the ${nameOf(largest.feature)}${bound}.`
    : `Not in the cost: ${all.length} features the drawing's reading does not fully size; the largest of the ${sized.length} that can be bounded is the ${nameOf(largest.feature)}${bound}.`;
}
