// A part's inspection plan as the Cost Guide shows it: for every tolerance of its features, the measuring instrument that checks
// it. Pure. The shapes mirror the backend (services/inspection-plan.service.ts, costing/shared/inspection/gauge-selection.ts).
// A tolerance is held in micrometres: twice a +/- value, a zone's width, or a roughness as it is.

export type GaugeVerdict = 'recommended' | 'review' | 'none' | 'not_covered';

export interface GaugeChoice {
  verdict: GaugeVerdict;
  instrument: string | null;
  accuracyUm: number | null;
  /** The tolerance over the instrument's accuracy: 10 and above is the rule, 4 and above needs a gauge study. */
  ratio: number | null;
  reason: string;
  basis: string | null;
  source: string | null;
}

export interface PlannedCheck {
  featureKey: string | null;
  label: string;
  featureType: string;
  faceIds: number[];
  sizeMm: number | null;
  category: string;
  value: number;
  unit: 'mm' | 'um' | 'deg';
  requirementSource: string;
  toleranceUm: number;
  measures: string | null;
  gauge: GaugeChoice;
}

/** GET /bom-items/:id/inspection-plan */
export interface InspectionPlan {
  checks: PlannedCheck[];
  instruments: { instrument: string; checks: number; needsStudy: number }[];
  summary: { recommended: number; review: number; none: number; notCovered: number };
  rule: { recommended: number; review: number; basis: string } | null;
  missing: string | null;
}

const trim = (value: number, digits: number) => String(Math.round(value * 10 ** digits) / 10 ** digits);

const CATEGORY_LABELS: Record<string, string> = {
  tolerance: 'Size', diamTolerance: 'Diameter', positionTolerance: 'Position', roughness: 'Roughness Ra', roughnessRz: 'Roughness Rz',
  bendAngleTolerance: 'Bend angle', circularity: 'Circularity', concentricity: 'Concentricity', cylindricity: 'Cylindricity', flatness: 'Flatness',
  parallelism: 'Parallelism', perpendicularity: 'Perpendicularity', profileOfSurface: 'Profile of a surface', runout: 'Runout', totalRunout: 'Total runout',
  straightness: 'Straightness', symmetry: 'Symmetry', angularity: 'Angularity',
};
/** Requirements written with a plus and minus. */
const SYMMETRIC: ReadonlySet<string> = new Set(['tolerance', 'diamTolerance']);

/** A requirement as it is written on a drawing: "Diameter ±0.005 mm", "Flatness 0.02 mm", "Roughness Ra 0.8 µm", "Bend angle ±1°". */
export function requirementLabel(check: Pick<PlannedCheck, 'category' | 'value' | 'unit'>): string {
  const name = CATEGORY_LABELS[check.category] ?? check.category;
  const unit = check.unit === 'um' ? ' µm' : check.unit === 'deg' ? '°' : ' mm';
  return `${name} ${SYMMETRIC.has(check.category) || check.unit === 'deg' ? '±' : ''}${trim(check.value, 4)}${unit}`;
}

/** A feature as a person reads it: "SimpleHole:3" is "Simple hole 3". */
export function featureLabel(label: string): string {
  const [type = label, number] = label.split(':');
  const words = type.replace(/V2$/, '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}${number ? ` ${number}` : ''}`;
}

export interface VerdictLabel { text: string; tone: 'good' | 'warn' | 'bad' | 'muted' }

/** A choice in a few words, with its tone: fine enough, usable with a study, nothing fine enough, or nothing of its kind. */
export function verdictLabel(gauge: Pick<GaugeChoice, 'verdict' | 'ratio'>): VerdictLabel {
  const ratio = gauge.ratio === null ? '' : ` · ${trim(gauge.ratio, 1)} to 1`;
  switch (gauge.verdict) {
    case 'recommended': return { text: `Fine enough${ratio}`, tone: 'good' };
    case 'review': return { text: `Needs a gauge study${ratio}`, tone: 'warn' };
    case 'none': return { text: `Nothing on file is fine enough${ratio}`, tone: 'bad' };
    default: return { text: 'No instrument on file for this', tone: 'muted' };
  }
}

/**
 * What the plan comes to, in one sentence: how many tolerances, how many have an instrument that is fine enough, how many need a
 * gauge study, and how many have none. Null for a part with no tolerance: there is nothing to check.
 */
export function planSentence(plan: Pick<InspectionPlan, 'checks' | 'summary'> | null | undefined): string | null {
  if (!plan || plan.checks.length === 0) return null;
  const n = plan.checks.length;
  const { recommended, review, none, notCovered } = plan.summary;
  const parts = [`${String(recommended)} of ${String(n)} tolerance${n === 1 ? '' : 's'} ${recommended === 1 && n === 1 ? 'has' : 'have'} an instrument that is fine enough`];
  if (review > 0) parts.push(`${String(review)} need${review === 1 ? 's' : ''} a gauge study`);
  if (none > 0) parts.push(`${String(none)} ${none === 1 ? 'is' : 'are'} finer than any instrument on file`);
  if (notCovered > 0) parts.push(`${String(notCovered)} ${notCovered === 1 ? 'is' : 'are'} of a kind no instrument on file measures`);
  return `${parts.join(', ')}.`;
}

/** The checks in the order a quality engineer reads them: what has no instrument first, then what needs a study, then the rest; within each, the tightest first. */
export function checksInOrder(checks: readonly PlannedCheck[]): PlannedCheck[] {
  const order: Record<GaugeVerdict, number> = { none: 0, not_covered: 1, review: 2, recommended: 3 };
  return [...checks].sort((a, b) => order[a.gauge.verdict] - order[b.gauge.verdict] || a.toleranceUm - b.toleranceUm || a.label.localeCompare(b.label));
}
