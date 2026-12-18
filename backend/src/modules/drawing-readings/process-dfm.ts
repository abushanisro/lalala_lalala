import { readingFromAi } from './drawing-reading';
import type { DfmReport, DfmSeverity } from '../dfm/dfm-report';
import type { DrawingFactsInput } from '../dfm/drawing-facts';

export interface PartReading {
  ref: string;
  reading: DrawingFactsInput;
}

export interface OptionDfm {
  critical: number;
  major: number;
  minor: number;
  issues: { severity: DfmSeverity; title: string; recommendation: string }[];
  unavailable: number;
  missing: number;
}

export const MAX_PART_READINGS = 30;
const MAX_OPTION_ISSUES = 3,
  MAX_MODEL_ISSUES = 2,
  MAX_REF_CHARS = 200;

export function partReadingsFrom(raw: unknown): PartReading[] {
  let list: unknown;
  try {
    list = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  return list.slice(0, MAX_PART_READINGS).flatMap((entry) => {
    if (typeof entry !== 'object' || entry === null) return [];
    const { ref, reading } = entry as { ref?: unknown; reading?: unknown };
    if (
      typeof ref !== 'string' ||
      !ref.trim() ||
      typeof reading !== 'object' ||
      reading === null
    )
      return [];
    try {
      const r = readingFromAi({ ...(reading as object), isDrawing: true });
      return [
        {
          ref: ref.trim().slice(0, MAX_REF_CHARS),
          reading: {
            material: r.material,
            shape: r.shape,
            holes: r.holes,
            features: r.features,
            tolerances: r.tolerances,
            generalTolerance: r.generalTolerance,
            unsure: r.unsure,
          },
        },
      ];
    } catch {
      return [];
    }
  });
}

export function optionDfmOf(report: DfmReport): OptionDfm {
  return {
    critical: report.summary.critical,
    major: report.summary.major,
    minor: report.summary.minor,
    issues: report.findings
      .filter((f) => f.severity !== 'minor')
      .slice(0, MAX_OPTION_ISSUES)
      .map((f) => ({
        severity: f.severity,
        title: f.title,
        recommendation: f.recommendation,
      })),
    unavailable: report.summary.unavailable,
    missing: report.missing.length,
  };
}

export function dfmCard(
  byPart: ReadonlyArray<{ ref: string; reports: readonly DfmReport[] }>,
): string {
  if (byPart.length === 0) return '';
  const lines = byPart.map(({ ref, reports }) => {
    const clear = reports
      .filter((r) => r.summary.critical + r.summary.major === 0)
      .map((r) => r.process);
    const flagged = reports
      .filter((r) => r.summary.critical + r.summary.major > 0)
      .map((r) => {
        const worst = r.findings
          .filter((f) => f.severity !== 'minor')
          .slice(0, MAX_MODEL_ISSUES)
          .map((f) => `${f.severity}: ${f.title}`)
          .join('; ');
        return `  - ${r.process}: ${r.summary.critical} critical, ${r.summary.major} major (${worst})`;
      });
    return [
      `${ref}:`,
      ...flagged,
      ...(clear.length ? [`  - no critical or major finding: ${clear.join(', ')}`] : []),
    ].join('\n');
  });
  return [
    'DFM of each drawing against each process, worked by code from the drawing reading and the capability tables (memory/): data for you to weigh, not to restate as your own. A critical finding means no operation on file holds a requirement with that process; a major one means a machining operation the process does not include, or a drawing that disagrees with itself. Walls, tool access and undercuts are not judged from a drawing.',
    ...lines,
  ].join('\n');
}

export const DFM_RULE =
  "Weigh the DFM findings you are given. Recommend first a process with no critical finding for the part when one could make it; where you still recommend one with a critical finding, its reason must say why (the person named it, or no process holds that requirement). Mention a major finding in that option's reason when it decides the order. Never invent a finding.";
