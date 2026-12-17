import { Injectable, Logger } from '@nestjs/common';

import { DatabaseService } from '../../common/database/database.service';
import { MACHINING_REFERENCE_SOURCE_VERSION } from '../bom-items/costing/machining/lookup/machining-lookup-tables';
import {
  measureKindOf, resolveGaugeRule, resolveInstruments, toleranceUm,
  type GaugeChoice, type GaugeRule, type Instrument, type MeasureKind,
} from '../bom-items/costing/shared/inspection/gauge-selection';
import { gaugeFor } from '../bom-items/costing/shared/inspection/inspection-time';
import { FeatureToleranceService } from '../bom-items/services/feature-tolerance.service';

import type { GtolCategory } from '../bom-items/costing/shared/tolerance/process-capability';

/** One tolerance of one feature with the instrument that checks it. */
export interface PlannedCheck {
  featureKey: string | null;
  /** The feature as the tolerance editor names it ("SimpleHole:3"). */
  label: string;
  featureType: string;
  /** Its faces, for the 3D view. */
  faceIds: number[];
  sizeMm: number | null;
  category: GtolCategory;
  /** The requirement as entered: a +/- value or a zone width in mm, a roughness in micrometres, a bend angle in degrees. */
  value: number;
  unit: 'mm' | 'um' | 'deg';
  /** Where the requirement comes from (entered by hand, the tolerance policy, the model, the drawing). */
  requirementSource: string;
  /** The tolerance the instrument is held against, micrometres. */
  toleranceUm: number;
  measures: MeasureKind | null;
  gauge: GaugeChoice;
}

export interface InspectionPlan {
  checks: PlannedCheck[];
  /** The instruments the plan needs, with how many tolerances each checks; the one that checks the most first. */
  instruments: { instrument: string; checks: number; needsStudy: number }[];
  /** How many tolerances have a recommended instrument, one to be proven by a study, none fine enough, or none of their kind. */
  summary: { recommended: number; review: number; none: number; notCovered: number };
  /** The rule the choices were made by, in the words of its source; null when it is not on file. */
  rule: { recommended: number; review: number; basis: string } | null;
  /** Set when the plan could not be made: the catalogue or the rule is not on file. */
  missing: string | null;
}

const EMPTY_SUMMARY = { recommended: 0, review: 0, none: 0, notCovered: 0 };
/** The unit a requirement is entered in: micrometres for the two roughnesses, degrees for a bend angle, mm for every other. */
const unitOf = (category: GtolCategory): PlannedCheck['unit'] => (category === 'roughness' || category === 'roughnessRz' ? 'um' : category === 'bendAngleTolerance' ? 'deg' : 'mm');

/**
 * The inspection plan of a part: for every tolerance its features carry (entered on the part, set by its tolerance policy, or read
 * from its model or drawing), the measuring instrument that checks it, chosen from the staged catalogue by the staged rule
 * (bom-items/costing/shared/inspection/gauge-selection.ts, migration 1204). It chooses and explains; it prices nothing.
 */
@Injectable()
export class InspectionPlanService {
  private readonly logger = new Logger(InspectionPlanService.name);

  constructor(private readonly tolerances: FeatureToleranceService, private readonly database: DatabaseService) {}

  private catalogue: { instruments: Instrument[]; rule: GaugeRule } | null = null;

  async plan(id: string, accessToken: string): Promise<InspectionPlan> {
    // The part's tolerances are read first: a part the person cannot see is "not found" before anything else is said.
    const resolved = await this.tolerances.get(id, accessToken);
    const reference = await this.reference(accessToken);
    if ('missing' in reference) return { checks: [], instruments: [], summary: EMPTY_SUMMARY, rule: null, missing: reference.missing };
    const { instruments, rule } = reference;

    const checks: PlannedCheck[] = resolved.instances.flatMap(({ instance, requirements }) => requirements.map((requirement) => {
      const measures = measureKindOf(requirement.category, instance.featureType);
      const held = toleranceUm(requirement.category, requirement.value);
      return {
        featureKey: instance.key, label: instance.label, featureType: instance.featureType, faceIds: instance.faceIds, sizeMm: instance.sizeMm,
        category: requirement.category, value: requirement.value, unit: unitOf(requirement.category),
        requirementSource: requirement.source, toleranceUm: held, measures,
        gauge: gaugeFor(instance, requirement, instruments, rule),
      };
    }));

    const needed = new Map<string, { checks: number; needsStudy: number }>();
    for (const check of checks) {
      if (!check.gauge.instrument || (check.gauge.verdict !== 'recommended' && check.gauge.verdict !== 'review')) continue;
      const before = needed.get(check.gauge.instrument) ?? { checks: 0, needsStudy: 0 };
      needed.set(check.gauge.instrument, { checks: before.checks + 1, needsStudy: before.needsStudy + (check.gauge.verdict === 'review' ? 1 : 0) });
    }
    const count = (verdict: GaugeChoice['verdict']) => checks.filter((check) => check.gauge.verdict === verdict).length;
    return {
      checks,
      instruments: [...needed.entries()].map(([instrument, n]) => ({ instrument, ...n })).sort((a, b) => b.checks - a.checks || a.instrument.localeCompare(b.instrument)),
      summary: { recommended: count('recommended'), review: count('review'), none: count('none'), notCovered: count('not_covered') },
      rule: { recommended: rule.recommended, review: rule.review, basis: rule.basis.recommended },
      missing: null,
    };
  }

  /** The staged catalogue and rule, read once as the person (the reference tables are readable by every member). A failed read is not kept. */
  private async reference(accessToken: string): Promise<{ instruments: Instrument[]; rule: GaugeRule } | { missing: string }> {
    if (this.catalogue) return this.catalogue;
    const client = this.database.getUserClient(accessToken);
    const table = async (key: string): Promise<{ rows: Record<string, unknown>[] | null; failed: boolean }> => {
      const { data, error } = await client.from('machining_reference_data').select('raw')
        .eq('category', 'lookup_table').eq('source_version', MACHINING_REFERENCE_SOURCE_VERSION).eq('key', key).maybeSingle();
      const rows = (data as { raw?: { rows?: unknown } } | null)?.raw?.rows;
      // The database's own words go to the log: `missing` is shown to the person, and those words name tables and columns.
      if (error) this.logger.warn(`${key} could not be read: ${error.message}`);
      return { rows: Array.isArray(rows) ? rows as Record<string, unknown>[] : null, failed: error != null };
    };
    const [staged, ratios] = await Promise.all([table('inspection_instruments'), table('inspection_gauge_rule')]);
    const instruments = resolveInstruments(staged.rows);
    const rule = resolveGaugeRule(ratios.rows);
    if (instruments.length === 0) return { missing: `The instrument catalogue ${staged.failed ? 'could not be read just now' : 'is not on file'} (inspection_instruments, migration 1204).` };
    if (!rule) return { missing: `The gauge selection rule ${ratios.failed ? 'could not be read just now' : 'is not on file'} (inspection_gauge_rule, migration 1204).` };
    this.catalogue = { instruments, rule };
    return this.catalogue;
  }
}
