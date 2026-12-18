import { drawnFaces } from './part-features';

export type DfmEngine = 'machining' | 'forging' | 'plastic molding' | 'sand casting';
export type DfmSeverity = 'critical' | 'major' | 'minor';

export interface DfmIssue {
  id: string;
  rule: string;
  severity: DfmSeverity;
  issue: string;
  limit: string;
  advice: string;
  places: number[][];
}

export interface PartDfm {
  engine: DfmEngine;
  judged: boolean;
  issues: DfmIssue[];
  passed: number;
  notJudged: { check: string; why: string }[];
  notes: string[];
  outcomes: DfmOutcome[];
}

export interface DfmOutcome {
  rule: string;
  name: string;
  status: 'passed' | 'failed' | 'not_evaluated';
  detail: string;
}

export const MAX_DFM_ISSUES = 24;
const MAX_NOT_JUDGED = 12,
  MAX_PLACES = 200,
  MAX_FACES = 1500;
const ORDER: readonly DfmSeverity[] = ['critical', 'major', 'minor'];

type Row = Record<string, unknown>;
const row = (value: unknown): Row =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Row)
    : {};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown, max = 400): string =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
const figure = (value: number): string => String(Number(value.toFixed(3)));
const severityOf = (value: unknown): DfmSeverity => {
  const said = text(value, 20).toLowerCase();
  return said === 'critical' || said === 'major' ? said : 'minor';
};

export function dfmEngineOf(family: unknown): DfmEngine {
  if (family === 'forged') return 'forging';
  if (family === 'plastic_molded') return 'plastic molding';
  if (family === 'sand_cast') return 'sand casting';
  return 'machining';
}

function bounded(places: number[][]): number[][] {
  const kept: number[][] = [];
  let faces = 0;
  for (const place of places.slice(0, MAX_PLACES)) {
    if (faces >= MAX_FACES) break;
    const some = place.slice(0, MAX_FACES - faces);
    faces += some.length;
    kept.push(some);
  }
  return kept;
}

function numbered(issues: Omit<DfmIssue, 'id'>[]): DfmIssue[] {
  return ORDER.flatMap((severity) =>
    issues.filter((issue) => issue.severity === severity),
  )
    .slice(0, MAX_DFM_ISSUES)
    .map((issue, index) => ({ id: `d${index + 1}`, ...issue }));
}

const notJudgedOf = (
  rows: { check: string; why: string }[],
): { check: string; why: string }[] =>
  rows.filter((r) => r.check !== '').slice(0, MAX_NOT_JUDGED);

interface CheckFinding {
  rule: string;
  severity: string;
  label: string;
  limit: string;
  recommendation: string;
  occurrences: readonly { featureId: string; occurrenceIndex: number }[];
  faces: readonly number[];
}
interface CheckResult {
  findings: readonly CheckFinding[];
  checks: readonly { rule?: string; name: string; status: string; detail: string }[];
}

export function dfmOfChecks(
  engine: DfmEngine,
  view: { status: string; result: CheckResult | null; reasons: readonly string[] },
  featureGraph: unknown,
): PartDfm {
  if (view.status !== 'ok' || !view.result)
    return {
      engine,
      judged: false,
      issues: [],
      passed: 0,
      notJudged: [],
      notes: view.reasons.map((reason) => text(reason)).filter(Boolean),
      outcomes: [],
    };
  const drawn = drawnFaces(featureGraph);
  const byId = new Map(
    list(row(row(featureGraph)['feature_graph_v2'])['features'])
      .map(row)
      .map((feature) => [feature['id'], list(feature['occurrences']).map(row)] as const),
  );
  const seen = (faces: unknown): number[] =>
    list(faces).filter(
      (face): face is number => typeof face === 'number' && drawn.has(face),
    );
  const issues = view.result.findings.map((finding): Omit<DfmIssue, 'id'> => {
    const ofFeatures = finding.occurrences
      .map((at) => seen(byId.get(at.featureId)?.[at.occurrenceIndex]?.['face_ids']))
      .filter((faces) => faces.length > 0);
    const loose = seen(finding.faces);
    return {
      rule: text(finding.rule, 80),
      severity: severityOf(finding.severity),
      issue: text(finding.label),
      limit: text(finding.limit, 200),
      advice: text(finding.recommendation),
      places: bounded(
        ofFeatures.length > 0 ? ofFeatures : loose.length > 0 ? [loose] : [],
      ),
    };
  });
  const { checks } = view.result;
  return {
    engine,
    judged: true,
    issues: numbered(issues),
    passed: checks.filter((check) => check.status === 'passed').length,
    notJudged: notJudgedOf(
      checks
        .filter((check) => check.status === 'not_evaluated')
        .map((check) => ({ check: text(check.name, 120), why: text(check.detail, 240) })),
    ),
    notes:
      view.result.findings.length > MAX_DFM_ISSUES
        ? [
            `${view.result.findings.length - MAX_DFM_ISSUES} more findings of lower severity are not listed.`,
          ]
        : [],
    outcomes: checks.map((check): DfmOutcome => ({
      rule: text(check.rule ?? check.name, 80),
      name: text(check.name, 120),
      status:
        check.status === 'passed' || check.status === 'failed'
          ? check.status
          : 'not_evaluated',
      detail: text(check.detail, 240),
    })),
  };
}

interface RuleFinding {
  rule: string;
  title: string;
  severity: string;
  measured: number;
  threshold: number;
  comparison: '<' | '>';
  unit: string | null;
  note: string | null;
  faces: readonly number[];
  label?: string;
}
interface RuleResult {
  findings: readonly RuleFinding[];
  passed: readonly string[];
  notEvaluated: readonly { rule: string; reason: string }[];
  notes?: readonly string[];
}

export function dfmOfRules(
  engine: DfmEngine,
  view: { status: string; result: RuleResult | null; reasons: readonly string[] },
  featureGraph: unknown,
  facesAreTheModels: boolean,
): PartDfm {
  const reasons = view.reasons.map((reason) => text(reason)).filter(Boolean);
  if (view.status !== 'ok' || !view.result)
    return {
      engine,
      judged: false,
      issues: [],
      passed: 0,
      notJudged: [],
      notes: reasons,
      outcomes: [],
    };
  const drawn = facesAreTheModels ? drawnFaces(featureGraph) : new Set<number>();
  const issues = view.result.findings.map((finding): Omit<DfmIssue, 'id'> => {
    const unit = finding.unit ? ` ${finding.unit}` : '',
      side = finding.comparison === '<' ? 'below' : 'above',
      severity = severityOf(finding.severity);
    const faces = finding.faces.filter((face) => drawn.has(face));
    return {
      rule: text(finding.rule, 80),
      severity,
      issue:
        text(finding.label) ||
        `${text(finding.title, 120)}: ${figure(finding.measured)}${unit} (${side} the ${severity} limit ${figure(finding.threshold)})`,
      limit: `${finding.comparison === '<' ? 'not below' : 'not above'} ${figure(finding.threshold)}${unit}`,
      advice: text(finding.note),
      places: bounded(faces.length > 0 ? [faces] : []),
    };
  });
  return {
    engine,
    judged: true,
    issues: numbered(issues),
    passed: view.result.passed.length,
    notJudged: notJudgedOf(
      view.result.notEvaluated.map((rule) => ({
        check: text(rule.rule, 120),
        why: text(rule.reason, 240),
      })),
    ),
    notes: [
      ...reasons,
      ...(view.result.notes ?? []).map((note) => text(note)).filter(Boolean),
      ...(facesAreTheModels
        ? []
        : [
            "The casting analysis numbers the part's faces its own way, so these findings cannot be lit up in the 3D model here: the part's own page shows them.",
          ]),
      ...(view.result.findings.length > MAX_DFM_ISSUES
        ? [
            `${view.result.findings.length - MAX_DFM_ISSUES} more findings of lower severity are not listed.`,
          ]
        : []),
    ],
    outcomes: [
      ...[...new Set(view.result.findings.map((f) => text(f.rule, 80)))].map(
        (rule): DfmOutcome => ({ rule, name: rule, status: 'failed', detail: '' }),
      ),
      ...view.result.passed.map((rule): DfmOutcome => ({
        rule: text(rule, 80),
        name: text(rule, 80),
        status: 'passed',
        detail: '',
      })),
      ...view.result.notEvaluated.map((r): DfmOutcome => ({
        rule: text(r.rule, 80),
        name: text(r.rule, 80),
        status: 'not_evaluated',
        detail: text(r.reason, 240),
      })),
    ],
  };
}
