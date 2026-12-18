import { Injectable, Logger } from '@nestjs/common';

import { DatabaseService } from '../../common/database/database.service';
import { MACHINING_REFERENCE_SOURCE_VERSION } from '../bom-items/costing/machining/lookup/machining-lookup-tables';
import {
  measureKindOf,
  resolveGaugeRule,
  resolveInstruments,
  toleranceUm,
  type GaugeChoice,
  type GaugeRule,
  type Instrument,
  type MeasureKind,
} from '../bom-items/costing/shared/inspection/gauge-selection';
import { gaugeFor } from '../bom-items/costing/shared/inspection/inspection-time';
import { FeatureToleranceService } from '../bom-items/services/feature-tolerance.service';

import type { GtolCategory } from '../bom-items/costing/shared/tolerance/process-capability';

export interface PlannedCheck {
  featureKey: string | null;
  label: string;
  featureType: string;
  faceIds: number[];
  sizeMm: number | null;
  category: GtolCategory;
  value: number;
  unit: 'mm' | 'um' | 'deg';
  requirementSource: string;
  toleranceUm: number;
  measures: MeasureKind | null;
  gauge: GaugeChoice;
}

export interface InspectionPlan {
  checks: PlannedCheck[];
  instruments: { instrument: string; checks: number; needsStudy: number }[];
  summary: { recommended: number; review: number; none: number; notCovered: number };
  rule: { recommended: number; review: number; basis: string } | null;
  missing: string | null;
}

const EMPTY_SUMMARY = { recommended: 0, review: 0, none: 0, notCovered: 0 };
const unitOf = (category: GtolCategory): PlannedCheck['unit'] =>
  category === 'roughness' || category === 'roughnessRz'
    ? 'um'
    : category === 'bendAngleTolerance'
      ? 'deg'
      : 'mm';

@Injectable()
export class InspectionPlanService {
  private readonly logger = new Logger(InspectionPlanService.name);

  constructor(
    private readonly tolerances: FeatureToleranceService,
    private readonly database: DatabaseService,
  ) {}

  private catalogue: { instruments: Instrument[]; rule: GaugeRule } | null = null;

  async plan(id: string, accessToken: string): Promise<InspectionPlan> {
    const resolved = await this.tolerances.get(id, accessToken);
    const reference = await this.reference(accessToken);
    if ('missing' in reference)
      return {
        checks: [],
        instruments: [],
        summary: EMPTY_SUMMARY,
        rule: null,
        missing: reference.missing,
      };
    const { instruments, rule } = reference;

    const checks: PlannedCheck[] = resolved.instances.flatMap(
      ({ instance, requirements }) =>
        requirements.map((requirement) => {
          const measures = measureKindOf(requirement.category, instance.featureType);
          const held = toleranceUm(requirement.category, requirement.value);
          return {
            featureKey: instance.key,
            label: instance.label,
            featureType: instance.featureType,
            faceIds: instance.faceIds,
            sizeMm: instance.sizeMm,
            category: requirement.category,
            value: requirement.value,
            unit: unitOf(requirement.category),
            requirementSource: requirement.source,
            toleranceUm: held,
            measures,
            gauge: gaugeFor(instance, requirement, instruments, rule),
          };
        }),
    );

    const needed = new Map<string, { checks: number; needsStudy: number }>();
    for (const check of checks) {
      if (
        !check.gauge.instrument ||
        (check.gauge.verdict !== 'recommended' && check.gauge.verdict !== 'review')
      )
        continue;
      const before = needed.get(check.gauge.instrument) ?? { checks: 0, needsStudy: 0 };
      needed.set(check.gauge.instrument, {
        checks: before.checks + 1,
        needsStudy: before.needsStudy + (check.gauge.verdict === 'review' ? 1 : 0),
      });
    }
    const count = (verdict: GaugeChoice['verdict']) =>
      checks.filter((check) => check.gauge.verdict === verdict).length;
    return {
      checks,
      instruments: [...needed.entries()]
        .map(([instrument, n]) => ({ instrument, ...n }))
        .sort((a, b) => b.checks - a.checks || a.instrument.localeCompare(b.instrument)),
      summary: {
        recommended: count('recommended'),
        review: count('review'),
        none: count('none'),
        notCovered: count('not_covered'),
      },
      rule: {
        recommended: rule.recommended,
        review: rule.review,
        basis: rule.basis.recommended,
      },
      missing: null,
    };
  }

  private async reference(
    accessToken: string,
  ): Promise<{ instruments: Instrument[]; rule: GaugeRule } | { missing: string }> {
    if (this.catalogue) return this.catalogue;
    const client = this.database.getUserClient(accessToken);
    const table = async (
      key: string,
    ): Promise<{ rows: Record<string, unknown>[] | null; failed: boolean }> => {
      const { data, error } = await client
        .from('machining_reference_data')
        .select('raw')
        .eq('category', 'lookup_table')
        .eq('source_version', MACHINING_REFERENCE_SOURCE_VERSION)
        .eq('key', key)
        .maybeSingle();
      const rows = (data as { raw?: { rows?: unknown } } | null)?.raw?.rows;
      if (error) this.logger.warn(`${key} could not be read: ${error.message}`);
      return {
        rows: Array.isArray(rows) ? (rows as Record<string, unknown>[]) : null,
        failed: error != null,
      };
    };
    const [staged, ratios] = await Promise.all([
      table('inspection_instruments'),
      table('inspection_gauge_rule'),
    ]);
    const instruments = resolveInstruments(staged.rows);
    const rule = resolveGaugeRule(ratios.rows);
    if (instruments.length === 0)
      return {
        missing: `The instrument catalogue ${staged.failed ? 'could not be read just now' : 'is not on file'} (inspection_instruments, migration 1204).`,
      };
    if (!rule)
      return {
        missing: `The gauge selection rule ${ratios.failed ? 'could not be read just now' : 'is not on file'} (inspection_gauge_rule, migration 1204).`,
      };
    this.catalogue = { instruments, rule };
    return this.catalogue;
  }
}
