/**
 * What a quote leaves uncosted, in a few short lines: the only notes the cost panel and the chat show beside a cost (user decision
 * 2026-12-09, "Show only cost gaps"). Read from the quote's structure, never from its warning text: an operation that cannot be costed
 * (lineDataGap, the rule Apply records as a No Cost Feature), an operation the route leaves out, a material with no price, an input the
 * quote cannot be priced without. A note on where a figure came from, a rule disclosed or a part of a cost left out (a setup time with
 * no data) is not a gap: it stays in the quote's warnings and in each line's calculation, and is not shown as a warning.
 */
import { isNoCostFeature, lineDataGap, unpricedReason, type RouteDataGapLine } from './engine-kernel';

/** The part of a quote the gaps are read from. */
export interface CostGapSource {
  processLines?: readonly (RouteDataGapLine & { rateSource?: string | null; operation?: string | null })[] | undefined;
  uncostedOperations?: readonly string[] | undefined;
  materialGrade?: string | null | undefined;
  materialCost?: number | null | undefined;
  materialSource?: string | null | undefined;
  scenarioReady?: boolean | undefined;
  missingInputs?: readonly string[] | undefined;
  warnings?: readonly string[] | undefined;
}

const UNNAMED_GRADES = new Set(['', 'unknown', 'not specified', 'none']);

/** The gaps of `quote`, each once, in the order a reader meets them: what stops it being priced, the material, then the operations. */
export function costGapsOf(quote: CostGapSource): string[] {
  const gaps: string[] = [];
  const named = new Set<string>();
  const add = (text: string, process?: string) => {
    if (process) named.add(process);
    if (!gaps.includes(text)) gaps.push(text);
  };

  // Not priced at all: an input the quote needs is missing (the material grade).
  if (quote.scenarioReady === false && (quote.missingInputs?.length ?? 0) > 0) {
    const reason = unpricedReason({ scenarioReady: false, missingInputs: quote.missingInputs ?? [] });
    if (reason) add(`Not priced: ${reason}.`);
  }

  // A material with no price on file: its cost is nothing, not an estimate.
  if (quote.materialSource === 'default' && !((quote.materialCost ?? 0) > 0) && quote.scenarioReady !== false) {
    const grade = (quote.materialGrade ?? '').trim();
    add(UNNAMED_GRADES.has(grade.toLowerCase())
      ? 'Material not costed: the part has no material grade.'
      : `Material not costed: "${grade}" has no price on file.`);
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

  // An operation the route leaves out of the cost entirely (no line of its own).
  for (const op of quote.uncostedOperations ?? []) {
    if (!named.has(op)) add(`${op} not costed.`, op);
  }
  return gaps.map((g) => g.replace(/\.\.$/, '.'));
}

/**
 * The gap of a part costed from its drawing whose measurement left machined features out for want of a depth on the reading
 * (drawing-measure.ts `unmeasured`): their machining is not in the cost and their material is still in the part's mass. One line,
 * naming the largest and how much it could take out. Null when nothing sized was left out, or the part is not measured from a drawing.
 */
export function unmeasuredFeaturesGap(drawingMeasure: unknown): string | null {
  const listed = (drawingMeasure as { unmeasured?: unknown } | null | undefined)?.unmeasured;
  const sized = (Array.isArray(listed) ? listed : [])
    .filter((u): u is { feature: string; upToMm3: number } => typeof u?.feature === 'string' && typeof u?.upToMm3 === 'number' && u.upToMm3 > 0)
    .sort((a, b) => b.upToMm3 - a.upToMm3);
  const largest = sized[0];
  if (!largest) return null;
  const cm3 = Math.round(largest.upToMm3 / 1000).toLocaleString('en-US');
  const name = largest.feature.replace(/^(A|An|\d+) /, '').trim();
  return sized.length === 1
    ? `Not in the cost: the ${name}, which the drawing's reading gives no depth for (up to ${cm3} cm³).`
    : `Not in the cost: ${sized.length} features the drawing's reading gives no depth for; the largest is the ${name} (up to ${cm3} cm³).`;
}

