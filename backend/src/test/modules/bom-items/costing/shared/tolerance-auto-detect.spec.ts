import { join } from 'path';
import * as rmp15 from '../../../../fixtures/rmp15-pmi-records.json';
import { specAsCalculators } from '../../../../../modules/bom-items/costing/machining/calculators/machining-calculator-spec';
import type { ProcessLineCost } from '../../../../../modules/bom-items/dto/cost-breakdown.dto';
import type { MHRRateInput } from '../../../../../modules/bom-items/costing/shared/core/cost-engine';
import {
  drawingGdtCallouts,
  resolveGdtCallouts,
} from '../../../../../modules/bom-items/costing/shared/physics/gdt-callouts';
import {
  COARSEST_STATED_RA_UM,
  detectTolerances,
  type ReadTolerance,
} from '../../../../../modules/bom-items/costing/shared/tolerance/auto-detect';
import {
  featureInstances,
  parseTolerancePolicy,
  resolveFeatureRequirements,
  type TolerancePolicy,
} from '../../../../../modules/bom-items/costing/shared/tolerance/feature-tolerances';
import {
  evaluateMachiningNeed,
  resolveOperationLinks,
} from '../../../../../modules/bom-items/costing/shared/tolerance/machining-need';
import {
  resolvePmiRecords,
  type PmiReviewRow,
} from '../../../../../modules/bom-items/costing/shared/tolerance/pmi-records';
import {
  itBandMm,
  resolveCapabilityTable,
  resolveIsoTable,
} from '../../../../../modules/bom-items/costing/shared/tolerance/process-capability';
import {
  evaluateToleranceDecisions,
  toleranceProfileOf,
} from '../../../../../modules/bom-items/costing/shared/tolerance/process-profile';
import { priceSecondaryMachining } from '../../../../../modules/bom-items/costing/shared/tolerance/secondary-machining-cost';
import {
  readMachiningMemoryCsv,
  realCapabilityRules,
  realSurfaceGrindingParams,
} from '../machining/real-reference-tables';
import { workbookFixture } from '../machining/workbook-fixture';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const {
  readCsv,
} = require('../../../../../../migrations/scripts/lib/memory-machine-seed.js');
const MEM = join(__dirname, '../../../../../../../memory');
const csv = (rel: string): Array<Record<string, any>> => readCsv(join(MEM, rel)).rows;
const capability = resolveCapabilityTable(
  csv('machining/lookup/tblGtolProcessCapabilities.csv'),
);
const iso = resolveIsoTable(csv('Standards/lookup/iso286_standard_tolerances.csv'));
const links = resolveOperationLinks(
  csv('machining/lookup/operation_capability_process.csv'),
);
const capabilityOf = new Map(links.map((l) => [l.operation, l.capabilityProcess]));

const FILE = 'f'.repeat(64);
const featureGraph = (records: any[], extra: Record<string, unknown> = {}) => ({
  pmi: {
    status: 'read',
    source: { file_sha256: FILE },
    gdt_callouts: [],
    records,
    ...extra,
  },
  feature_graph_v2: {
    features: [
      {
        id: 'hole',
        feature_type: 'SimpleHole',
        variant: 'through',
        occurrences: [
          { face_ids: [1], source_face_stable_ids: ['a'], diameter_mm: 8, depth_mm: 16 },
          { face_ids: [2], source_face_stable_ids: ['b'], diameter_mm: 8, depth_mm: 16 },
        ],
      },
      {
        id: 'face',
        feature_type: 'PlanarFace',
        variant: 'default',
        occurrences: [
          {
            face_ids: [0],
            source_face_stable_ids: ['p'],
            extent_mm: 50,
            extents_mm: [50, 40, 0],
          },
        ],
      },
      {
        id: 'slot',
        feature_type: 'Slot',
        variant: 'default',
        occurrences: [
          { face_ids: [5, 6], source_face_stable_ids: ['s', 't'], extent_mm: 15 },
        ],
      },
    ],
  },
});

const native = {
  source: 'native_pmi',
  validation: { status: 'verified', automation_ready: true },
};
const decoded = {
  source: 'decoded_graphics',
  validation: { status: 'decoded_cross_checked', automation_ready: false },
};
const diameter = (
  ref: string,
  nominal: number,
  plusMinus: number,
  faces: number[],
  over: Record<string, unknown> = {},
) => ({
  id: `pmi:${ref}`,
  annotation_ref: ref,
  record_type: 'dimension',
  dimension_type: 'diameter',
  nominal: { value: nominal, unit: 'mm' },
  tolerance: {
    lower_mm: -plusMinus,
    upper_mm: plusMinus,
    min_mm: nominal - plusMinus,
    max_mm: nominal + plusMinus,
  },
  basic: false,
  fingerprint: `fp-${ref}`,
  feature_ref: { face_ids: faces, association: 'engine diameter features of this size' },
  ...native,
  ...over,
});
const frame = (
  ref: string,
  characteristic: string,
  zone: number,
  faces: number[],
  over: Record<string, unknown> = {},
) => ({
  id: `pmi:${ref}`,
  annotation_ref: ref,
  record_type: 'gdt',
  characteristic,
  zone: { value: zone, unit: 'mm' },
  modifiers: [],
  datum_refs: [],
  fingerprint: `fp-${ref}`,
  feature_ref: {
    face_ids: faces,
    association: 'through the dimension of its CAD feature',
  },
  ...native,
  ...over,
});

const AUTO: TolerancePolicy = { mode: 'auto_detect' };
function run(input: {
  records: any[];
  family: string;
  primaryProcess?: string;
  policy?: TolerancePolicy;
  drawing?: unknown;
  reviews?: PmiReviewRow[];
  reading?: ReadTolerance[];
  generalTolerance?: string;
}) {
  const graph = featureGraph(input.records);
  const instances = featureInstances(graph.feature_graph_v2);
  const callouts = resolveGdtCallouts(graph, input.drawing ?? null);
  const finishRa = Number((input.drawing as any)?.surface_finish_ra);
  const detection = detectTolerances({
    instances,
    records: resolvePmiRecords(graph, input.reviews ?? []),
    callouts,
    drawingCallouts: drawingGdtCallouts(input.drawing ?? null),
    generalTolerances: (input.drawing as any)?.general_tolerances ?? null,
    drawingSurfaceFinish:
      finishRa > 0
        ? {
            raUm: finishRa,
            machinedPart:
              toleranceProfileOf(input.family).capability === 'feature_operation',
          }
        : null,
    drawingReading:
      input.reading || input.generalTolerance
        ? {
            tolerances: input.reading ?? [],
            generalTolerance: input.generalTolerance ?? null,
            bandOfGrade: (grade, sizeMm) => itBandMm(grade, sizeMm, iso),
          }
        : null,
  });
  const resolved = resolveFeatureRequirements({
    instances,
    manual: [],
    policy: input.policy ?? AUTO,
    callouts,
    detection,
  });
  const profile = toleranceProfileOf(input.family);
  const need =
    profile.capability === 'primary_process'
      ? evaluateMachiningNeed({
          primaryProcess: input.primaryProcess!,
          features: resolved.instances,
          capability,
          iso,
          links,
        })
      : profile.capability === 'feature_operation'
        ? evaluateMachiningNeed({
            primaryProcess: 'Machining',
            features: resolved.instances,
            capability,
            iso,
            links,
            primaryProcessOf: ({ instance }) =>
              capabilityOf.get(
                instance.featureType === 'PlanarFace' ? 'Face Milling' : 'Drilling',
              ) ?? null,
          })
        : null;
  const decisions = evaluateToleranceDecisions({
    profile,
    features: resolved.instances,
    need,
  });
  return { detection, resolved, need, decisions, profile, instances };
}
const decision = (r: ReturnType<typeof run>, label: string) =>
  r.decisions.find((d) => d.label === label)!;
const detected = (r: ReturnType<typeof run>, ref: string) =>
  r.detection.detected.find((d) => d.annotationRef === ref)!;

const machine = (
  machineClass: string,
  machineName: string,
  rate: number,
): MHRRateInput => ({
  rate,
  source: 'mhr_database',
  machineClass,
  machineName,
  commodityCode: null,
  labourRate: 30,
  operators: 1,
  setupTimeHr: 1,
});
const mill = { ...machine('3_axis_mill', 'Mill A', 60), maxSpindleRpm: 8000 };
const grinder = machine('reciprocating_surface_grinder', 'Grinder B', 45);
function price(r: ReturnType<typeof run>) {
  if (!r.need || r.profile.cost !== 'priced')
    return { lines: [] as ProcessLineCost[], warnings: [] as string[] };
  return priceSecondaryMachining({
    need: r.need,
    instances: r.instances,
    calculators: specAsCalculators(),
    lookupContext: {
      matClass: 'aluminum' as const,
      workbook: workbookFixture(),
      surfaceGrindingParams: realSurfaceGrindingParams('30.11'),
      capabilityRules: realCapabilityRules(),
    },
    machineFor: (calc) =>
      calc === 'Surface Grinding'
        ? grinder
        : ['Drilling', 'Reaming'].includes(calc)
          ? mill
          : undefined,
    batchSize: 100,
    costContext: {
      qairPerHr: 0,
      inspTimeMin: 0,
      samplingRate: 0,
      yieldPct: 1,
      netMatCost: 0,
      netWeightKg: 0,
      scrapPricePerKg: 0,
    },
  });
}
const total = (r: ReturnType<typeof run>) =>
  price(r).lines.reduce((t, l) => t + l.totalCost, 0);

describe('auto_detect: cases that add a machining cost', () => {
  it('1. a sand-cast Ø8 hole with native PMI ±0.010 is reamed, and the cost entry names the record, the feature and the reason', () => {
    const r = run({
      records: [diameter('Diameter1@Hole1', 8, 0.01, [1])],
      family: 'sand_cast',
      primaryProcess: 'Sand Casting',
    });
    expect(detected(r, 'Diameter1@Hole1')).toMatchObject({
      status: 'interpretable',
      category: 'diamTolerance',
      value: 0.01,
      basis: 'native_pmi',
      labels: ['SimpleHole:1'],
    });
    expect(decision(r, 'SimpleHole:1')).toMatchObject({
      decision: 'add_operation',
      judgedAs: 'Sand Casting',
    });
    expect(decision(r, 'SimpleHole:1').operations).toContain('Reaming');
    const { lines } = price(r);
    const entry = lines
      .flatMap((l) => l.featureBreakdown ?? [])
      .find((b) => b.name === 'SimpleHole:1')!;
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.reduce((t, l) => t + l.totalCost, 0)).toBeGreaterThan(0);
    expect(entry.basis!.requirement).toContain('Diameter1@Hole1');
    expect(entry.basis!.source).toBe('model PMI (detected), native');
    expect(entry.basis!.reason).toMatch(/Sand Casting best is IT/);
    expect(decision(r, 'SimpleHole:2').decision).toBe('no_requirement');
    expect(
      lines
        .flatMap((l) => l.featureBreakdown ?? [])
        .some((b) => b.name === 'SimpleHole:2'),
    ).toBe(false);
  });

  it('2. a die-cast face with flatness 0.02 gets a finishing operation that holds it', () => {
    const r = run({
      records: [frame('Flatness1@Plane1', 'flatness', 0.02, [0])],
      family: 'die_cast',
      primaryProcess: 'High Pressure Die Casting',
    });
    expect(decision(r, 'PlanarFace:1').decision).toBe('add_operation');
    expect(decision(r, 'PlanarFace:1').operations.length).toBeGreaterThan(0);
    expect(total(r)).toBeGreaterThan(0);
  });

  it('3. a sand-cast hole with position 0.05 is machined', () => {
    const r = run({
      records: [frame('Position1@Hole1', 'position', 0.05, [1])],
      family: 'sand_cast',
      primaryProcess: 'Sand Casting',
    });
    expect(decision(r, 'SimpleHole:1')).toMatchObject({ decision: 'add_operation' });
    expect(decision(r, 'SimpleHole:1').requirements).toEqual([
      expect.objectContaining({
        category: 'positionTolerance',
        value: 0.05,
        source: 'auto_detected',
      }),
    ]);
  });

  it('4. a decoded diameter an engineer approved for this content and file behaves like a native one', () => {
    const records = [diameter('Diameter1@Hole1', 8, 0.01, [1], decoded)];
    const approval: PmiReviewRow = {
      recordKey: 'pmi:Diameter1@Hole1',
      scope: 'record',
      decision: 'approved',
      recordFingerprint: 'fp-Diameter1@Hole1',
      fileSha256: FILE,
      reviewerId: 'u',
      reviewerEmail: null,
      reviewedAt: '2026-11-15T00:00:00Z',
      approvedValues: {},
      decodedStatus: 'decoded_cross_checked',
      basis: 'engineering_drawing',
      notes: null,
      supersededAt: null,
    };
    const r = run({
      records,
      family: 'sand_cast',
      primaryProcess: 'Sand Casting',
      reviews: [approval],
    });
    expect(detected(r, 'Diameter1@Hole1')).toMatchObject({
      status: 'interpretable',
      basis: 'engineer_approved',
    });
    expect(decision(r, 'SimpleHole:1').decision).toBe('add_operation');
    expect(total(r)).toBeGreaterThan(0);
  });
});

describe('auto_detect: cases that must not add a machining cost', () => {
  const sand = (records: any[], over: Partial<Parameters<typeof run>[0]> = {}) =>
    run({ records, family: 'sand_cast', primaryProcess: 'Sand Casting', ...over });
  const nothingCosted = (r: ReturnType<typeof run>) => {
    expect(r.decisions.some((d) => d.decision === 'add_operation')).toBe(false);
    expect(price(r).lines).toEqual([]);
  };

  it('5. a tolerance the process already holds is held: ±0.5 on a die-cast hole', () => {
    const r = run({
      records: [diameter('Diameter1@Hole1', 8, 0.5, [1])],
      family: 'die_cast',
      primaryProcess: 'High Pressure Die Casting',
    });
    expect(decision(r, 'SimpleHole:1').decision).toBe('held');
    nothingCosted(r);
  });

  it('6. under the assume_achieved policy the same PMI is detected and applies nothing', () => {
    const r = sand([diameter('Diameter1@Hole1', 8, 0.01, [1])], {
      policy: { mode: 'assume_achieved' },
    });
    expect(detected(r, 'Diameter1@Hole1').status).toBe('interpretable');
    expect(r.resolved.instances.every((i) => i.requirements.length === 0)).toBe(true);
    nothingCosted(r);
  });

  it('6b. with no policy set the detected tolerances apply by themselves, and a part whose files state none requires nothing', () => {
    expect(parseTolerancePolicy(null).policy).toEqual(AUTO);
    const none = sand([], { policy: parseTolerancePolicy(null).policy! });
    expect(none.resolved.instances.every((i) => i.requirements.length === 0)).toBe(true);
    nothingCosted(none);
  });

  it('7. the cad policy reads what it read before: face-linked callouts only, records ignored', () => {
    const graph = featureGraph([diameter('Diameter1@Hole1', 8, 0.01, [1])], {
      gdt_callouts: [{ type: 'flatness', tolerance: 0.02, face_ids: ['p'] }],
    });
    const instances = featureInstances(graph.feature_graph_v2);
    const callouts = resolveGdtCallouts(graph, null);
    const policy: TolerancePolicy = { mode: 'cad', replaceBelow: null };
    const before = resolveFeatureRequirements({
      instances,
      manual: [],
      policy,
      callouts,
    });
    const after = resolveFeatureRequirements({
      instances,
      manual: [],
      policy,
      callouts,
      detection: detectTolerances({
        instances,
        records: resolvePmiRecords(graph),
        callouts,
        drawingCallouts: [],
      }),
    });
    expect(after.instances).toEqual(before.instances);
    expect(after.unappliedCad).toEqual(before.unappliedCad);
    expect(after.instances.flatMap((i) => i.requirements)).toEqual([
      { category: 'flatness', value: 0.02, source: 'cad_model' },
    ]);
  });

  it('8. a drawing-only callout, a decoded value nobody approved and a stale approval are left for review', () => {
    const drawing = { gdt_callouts: [{ type: 'flatness', tolerance: 0.02 }] };
    const fromDrawing = sand([], { drawing });
    expect(fromDrawing.detection.detected).toEqual([
      expect.objectContaining({
        origin: 'drawing',
        status: 'review',
        reviewCode: 'drawing_only',
      }),
    ]);
    nothingCosted(fromDrawing);

    const unapproved = sand([diameter('Diameter1@Hole1', 8, 0.01, [1], decoded)]);
    expect(detected(unapproved, 'Diameter1@Hole1')).toMatchObject({
      status: 'review',
      reviewCode: 'decoded_unapproved',
    });
    nothingCosted(unapproved);

    const stale: PmiReviewRow = {
      recordKey: 'pmi:Diameter1@Hole1',
      scope: 'record',
      decision: 'approved',
      recordFingerprint: 'an-earlier-fingerprint',
      fileSha256: FILE,
      reviewerId: 'u',
      reviewerEmail: null,
      reviewedAt: '2026-11-01T00:00:00Z',
      approvedValues: {},
      decodedStatus: 'decoded_cross_checked',
      basis: 'engineering_drawing',
      notes: null,
      supersededAt: null,
    };
    const staleRun = sand([diameter('Diameter1@Hole1', 8, 0.01, [1], decoded)], {
      reviews: [stale],
    });
    expect(detected(staleRun, 'Diameter1@Hole1')).toMatchObject({
      status: 'review',
      reviewCode: 'stale_or_rejected',
    });
    nothingCosted(staleRun);
  });

  it('9. a basic dimension is not a requirement; a tolerance tied to no feature, or to a feature it is not read on, is left for review', () => {
    const r = sand([
      diameter('Basic1@Hole1', 8, 0.01, [1], { basic: true }),
      frame('Flatness1@Nowhere', 'flatness', 0.02, []),
      frame('Flatness2@Slot1', 'flatness', 0.02, [5]),
    ]);
    expect(detected(r, 'Basic1@Hole1').status).toBe('not_a_requirement');
    expect(detected(r, 'Flatness1@Nowhere')).toMatchObject({
      status: 'review',
      reviewCode: 'not_associated',
    });
    expect(detected(r, 'Flatness2@Slot1')).toMatchObject({
      status: 'review',
      reviewCode: 'unsupported_feature',
    });
    nothingCosted(r);
  });

  it('10. runout, profile, a radius tolerance and a zone with a material-condition modifier are left for review', () => {
    const r = sand([
      frame('Runout1@Hole1', 'circular_runout', 0.01, [1]),
      frame('Profile1@Plane1', 'profile_of_surface', 0.01, [0]),
      { ...diameter('Radius1@Hole1', 4, 0.005, [1]), dimension_type: 'radius' },
      frame('Position1@Hole1', 'position', 0.01, [1], {
        modifiers: ['maximum_material_requirement'],
      }),
    ]);
    expect(detected(r, 'Runout1@Hole1').reviewCode).toBe('unsupported_characteristic');
    expect(detected(r, 'Profile1@Plane1').reviewCode).toBe('unsupported_characteristic');
    expect(detected(r, 'Radius1@Hole1').reviewCode).toBe('unsupported_characteristic');
    expect(detected(r, 'Position1@Hole1').reviewCode).toBe('modifier_not_modelled');
    nothingCosted(r);
  });

  it('11. a drawing value that disagrees with the model, and two differing values on one feature, are conflicts and apply nothing', () => {
    const disagree = sand([frame('Flatness1@Plane1', 'flatness', 0.02, [0])], {
      drawing: { gdt_callouts: [{ type: 'flatness', tolerance: 0.05 }] },
    });
    expect(disagree.detection.conflicts).toEqual([
      expect.objectContaining({
        characteristic: 'flatness',
        drawingMm: 0.05,
        modelMm: [0.02],
      }),
    ]);
    expect(detected(disagree, 'Flatness1@Plane1')).toMatchObject({
      status: 'review',
      reviewCode: 'drawing_cad_conflict',
    });
    nothingCosted(disagree);

    const agree = sand([frame('Flatness1@Plane1', 'flatness', 0.02, [0])], {
      drawing: { gdt_callouts: [{ type: 'flatness', tolerance: 0.02 }] },
    });
    expect(agree.detection.conflicts).toEqual([]);
    expect(detected(agree, 'Flatness1@Plane1').status).toBe('interpretable');

    const twice = sand([
      diameter('Diameter1@Hole1', 8, 0.01, [1]),
      diameter('Diameter2@Hole1', 8, 0.05, [1]),
    ]);
    expect(twice.detection.detected.map((d) => d.reviewCode)).toEqual([
      'duplicate_differs',
      'duplicate_differs',
    ]);
    nothingCosted(twice);
  });

  it('12. a general tolerance is reported and applied to no feature', () => {
    for (const [text, standard] of [
      ['ISO 2768-m', 'ISO 2768'],
      ['ISO 8062-3 - DCTG 10', 'ISO 8062-3'],
      ['ASME Y14.5-2009', 'unsupported'],
    ] as const) {
      const r = sand([], { drawing: { general_tolerances: text, gdt_callouts: [] } });
      expect(r.detection.general).toMatchObject({ text, standard, applied: false });
      expect(r.resolved.instances.every((i) => i.requirements.length === 0)).toBe(true);
      nothingCosted(r);
    }
  });

  it('13. a requirement no operation on file holds, and one on a feature with no size, are left for review with no line', () => {
    const impossible = sand([diameter('Diameter1@Hole1', 8, 0.00001, [1])]);
    expect(decision(impossible, 'SimpleHole:1')).toMatchObject({
      decision: 'needs_review',
      operations: [],
    });
    nothingCosted(impossible);

    const graph = featureGraph([frame('Flatness1@Plane1', 'flatness', 0.02, [0])]);
    (graph.feature_graph_v2.features[1]!.occurrences[0] as any).extent_mm = undefined;
    const instances = featureInstances(graph.feature_graph_v2);
    const detection = detectTolerances({
      instances,
      records: resolvePmiRecords(graph),
      callouts: [],
      drawingCallouts: [],
    });
    const resolved = resolveFeatureRequirements({
      instances,
      manual: [],
      policy: AUTO,
      callouts: [],
      detection,
    });
    const need = evaluateMachiningNeed({
      primaryProcess: 'Sand Casting',
      features: resolved.instances,
      capability,
      iso,
      links,
    });
    const decisions = evaluateToleranceDecisions({
      profile: toleranceProfileOf('sand_cast'),
      features: resolved.instances,
      need,
    });
    expect(decisions.find((d) => d.label === 'PlanarFace:1')).toMatchObject({
      decision: 'needs_review',
    });
    expect(need.machiningRequired).toBe(false);
  });
});

describe('the same feature and tolerance, process by process', () => {
  const records = [diameter('Diameter1@Hole1', 8, 0.01, [1])];
  const of = (family: string, primaryProcess?: string) =>
    run({ records, family, primaryProcess });

  it('14. castings, forgings and machining price the operation; sheet metal and moulding review it', () => {
    const sand = of('sand_cast', 'Sand Casting');
    const hpdc = of('die_cast', 'High Pressure Die Casting');
    const forged = of('forged', 'Forging');
    const milled = of('milled');
    for (const r of [sand, hpdc, forged]) {
      expect(decision(r, 'SimpleHole:1').decision).toBe('add_operation');
      expect(total(r)).toBeGreaterThan(0);
    }
    expect(decision(sand, 'SimpleHole:1').judgedAs).toBe('Sand Casting');
    expect(decision(hpdc, 'SimpleHole:1').judgedAs).toBe('High Pressure Die Casting');
    expect(decision(forged, 'SimpleHole:1').judgedAs).toBe('Forging');

    expect(decision(milled, 'SimpleHole:1')).toMatchObject({
      decision: 'add_operation',
      judgedAs: 'Drilling',
    });
    expect(decision(milled, 'SimpleHole:1').operations).toContain('Reaming');
    expect(milled.profile).toMatchObject({
      process: 'Machining',
      operation: 'finer_operation',
      cost: 'priced',
    });
    expect(price(milled).lines.map((l) => l.process)).toEqual(['Reaming']);
    expect(total(milled)).toBeGreaterThan(0);

    for (const family of ['sheet_metal', 'plastic_molded']) {
      const r = of(family);
      expect(r.profile.capability).toBe('not_validated');
      expect(decision(r, 'SimpleHole:1')).toMatchObject({
        decision: 'needs_review',
        judgedAs: null,
        operations: [],
      });
      expect(decision(r, 'SimpleHole:1').reason).toMatch(
        /No validated tolerance capability/,
      );
      expect(decision(r, 'SimpleHole:2').decision).toBe('no_requirement');
      expect(price(r).lines).toEqual([]);
    }
  });

  it('15. the same requirement is the same on every process: only the decision differs', () => {
    const requirements = ['sand_cast', 'milled', 'sheet_metal', 'forged'].map((f) =>
      of(f, 'Sand Casting').resolved.instances.map((i) => i.requirements),
    );
    for (const r of requirements) expect(r).toEqual(requirements[0]);
  });
});

describe('a real STEP file with PMI (RMP-00015)', () => {
  const graph = rmp15 as any;
  const instances = featureInstances(graph.feature_graph_v2);
  const detection = detectTolerances({
    instances,
    records: resolvePmiRecords(graph),
    callouts: resolveGdtCallouts(graph, null),
    drawingCallouts: [],
  });
  const by = (ref: string) => detection.detected.find((d) => d.annotationRef === ref)!;

  it('reads the hole diameters, the position and the cylindricity as requirements on their holes', () => {
    const interpretable = detection.detected.filter((d) => d.status === 'interpretable');
    expect(interpretable.map((d) => d.category).sort()).toEqual([
      'cylindricity',
      'diamTolerance',
      'diamTolerance',
      'diamTolerance',
      'positionTolerance',
    ]);
    expect(by('Position1@Hole Pattern2')).toMatchObject({
      value: 0.15,
      basis: 'native_pmi',
    });
    expect(by('Position1@Hole Pattern2').labels).toHaveLength(4);
    for (const d of interpretable)
      expect(d.labels.every((l) => l.startsWith('SimpleHole:'))).toBe(true);
  });

  it('leaves the rest for review, each with its reason', () => {
    expect(by('Flatness2@Plane10').reviewCode).toBe('not_associated');
    expect(by('Position2@Simple Hole8').reviewCode).toBe('not_associated');
    expect(by('Width2@Width1(15)').reviewCode).toBe('decoded_unapproved');
    expect(
      detection.detected
        .filter((d) => d.characteristic === 'radius')
        .every((d) => d.reviewCode === 'unsupported_characteristic'),
    ).toBe(true);
    expect(
      detection.detected.every(
        (d) => d.status === 'interpretable' || d.reason.length > 0,
      ),
    ).toBe(true);
  });
});

describe("the drawing's surface finish note", () => {
  it('is never a requirement when it is not a roughness: a number read from beside the note is listed to be checked', () => {
    const instances = featureInstances(featureGraph([]).feature_graph_v2);
    const detection = detectTolerances({
      instances,
      records: [],
      callouts: [],
      drawingCallouts: [],
      drawingSurfaceFinish: { raUm: 2768, machinedPart: true },
    });
    expect(detection.detected).toHaveLength(1);
    expect(detection.detected[0]).toMatchObject({
      recordId: 'drawing:finish',
      status: 'review',
      reviewCode: 'uncertain_reading',
      featureKeys: [],
    });
    expect(detection.detected[0]?.reason).toBe(
      'Ra 2768 µm is not a surface roughness (the coarsest a drawing states is Ra 50 µm): the finish note was misread. Check it on the drawing and enter the roughness on the features it applies to.',
    );
    const coarse = detectTolerances({
      instances,
      records: [],
      callouts: [],
      drawingCallouts: [],
      drawingSurfaceFinish: { raUm: COARSEST_STATED_RA_UM, machinedPart: true },
    });
    expect(coarse.detected[0]).toMatchObject({ status: 'interpretable', value: 50 });
  });

  const finish = (r: ReturnType<typeof run>) =>
    r.detection.detected.find((d) => d.recordId === 'drawing:finish')!;

  it('is a requirement on every surface of a machined part, by itself, and says where it was read', () => {
    const r = run({
      records: [],
      family: 'milled',
      drawing: { surface_finish_ra: 1.6 },
      policy: parseTolerancePolicy(null).policy!,
    });
    expect(finish(r)).toMatchObject({
      origin: 'drawing',
      characteristic: 'roughness',
      category: 'roughness',
      value: 1.6,
      stated: 'Ra 1.6 µm',
      basis: 'drawing_note',
      status: 'interpretable',
      labels: ['SimpleHole:1', 'SimpleHole:2', 'PlanarFace:1', 'Slot:1'],
      reason: "Ra 1.6 µm on every machined surface: the part's 4 surface features.",
    });
    for (const { requirements } of r.resolved.instances) {
      expect(requirements).toEqual([
        {
          category: 'roughness',
          value: 1.6,
          source: 'auto_detected',
          origin: {
            recordId: 'drawing:finish',
            annotationRef: 'surface finish note',
            basis: 'drawing_note',
            stated: 'Ra 1.6 µm',
          },
        },
      ]);
    }
    expect(r.decisions).toHaveLength(4);
    expect(r.decisions.every((d) => d.requirements.length === 1)).toBe(true);
  });

  it('gives way to a value entered on the feature, category by category', () => {
    const graph = featureGraph([]);
    const instances = featureInstances(graph.feature_graph_v2);
    const detection = detectTolerances({
      instances,
      records: [],
      callouts: [],
      drawingCallouts: [],
      drawingSurfaceFinish: { raUm: 1.6, machinedPart: true },
    });
    const face = instances.find((i) => i.label === 'PlanarFace:1')!;
    const resolved = resolveFeatureRequirements({
      instances,
      manual: [{ featureKey: face.key!, category: 'roughness', value: 0.8 }],
      policy: AUTO,
      callouts: [],
      detection,
    });
    expect(
      resolved.instances.find((i) => i.instance.label === 'PlanarFace:1')!.requirements,
    ).toEqual([{ category: 'roughness', value: 0.8, source: 'manual' }]);
    expect(
      resolved.instances.find((i) => i.instance.label === 'Slot:1')!.requirements[0],
    ).toMatchObject({ value: 1.6, source: 'auto_detected' });
  });

  it('is not stated of an edge: an edge is no surface', () => {
    const instances = featureInstances({
      features: [
        {
          id: 'face',
          feature_type: 'PlanarFace',
          occurrences: [{ face_ids: [0], source_face_stable_ids: ['p'] }],
        },
        {
          id: 'edge',
          feature_type: 'Edge',
          occurrences: [{ face_ids: [1], source_face_stable_ids: ['e'] }],
        },
      ],
    });
    const detection = detectTolerances({
      instances,
      records: [],
      callouts: [],
      drawingCallouts: [],
      drawingSurfaceFinish: { raUm: 3.2, machinedPart: true },
    });
    expect(detection.detected[0]).toMatchObject({
      labels: ['PlanarFace:1'],
      reason: "Ra 3.2 µm on every machined surface: the part's 1 surface feature.",
    });
  });

  it('is not stated of a threaded hole: a thread is cut to its form, not to a surface finish', () => {
    const instances = featureInstances(featureGraph([]).feature_graph_v2);
    const tapped = instances.find((i) => i.label === 'SimpleHole:2')!;
    const detection = detectTolerances({
      instances,
      records: [],
      callouts: [],
      drawingCallouts: [],
      drawingSurfaceFinish: {
        raUm: 1.6,
        machinedPart: true,
        threaded: new Set([tapped.key!]),
      },
    });
    expect(detection.detected[0]?.labels).toEqual([
      'SimpleHole:1',
      'PlanarFace:1',
      'Slot:1',
    ]);
  });

  it('is listed for review on a part of another process: the note is about the surfaces machined after it, and adds no cost', () => {
    const r = run({
      records: [],
      family: 'sand_cast',
      primaryProcess: 'Sand Casting',
      drawing: { surface_finish_ra: 1.6 },
    });
    expect(finish(r)).toMatchObject({
      status: 'review',
      reviewCode: 'drawing_only',
      basis: null,
      featureKeys: [],
    });
    expect(finish(r).reason).toMatch(/enter it on the features that are machined/);
    expect(r.resolved.instances.every((i) => i.requirements.length === 0)).toBe(true);
    expect(total(r)).toBe(0);
  });

  it('is nothing where the drawing states none', () => {
    for (const drawing of [
      null,
      {},
      { surface_finish_ra: 0 },
      { surface_finish_ra: 'fine' },
    ]) {
      expect(run({ records: [], family: 'milled', drawing }).detection.detected).toEqual(
        [],
      );
    }
  });
});

describe("the tolerances the drawing's reading states, on the model's features", () => {
  const read = (over: Partial<ReadTolerance> = {}): ReadTolerance => ({
    kind: 'size',
    stated: '2X Ø8 ±0.01',
    characteristic: null,
    nominalMm: 8,
    diameter: true,
    bandMm: 0.02,
    fit: null,
    count: 2,
    unsure: false,
    ...over,
  });
  const milled = (
    reading: ReadTolerance[],
    over: Partial<Parameters<typeof run>[0]> = {},
  ) => run({ records: [], family: 'milled', reading, ...over });
  const stated = (r: ReturnType<typeof run>, text: string) =>
    r.detection.detected.find((d) => d.stated === text)!;

  it('a diameter tolerance goes on the holes of that diameter, when the model has as many as the drawing says', () => {
    const r = milled([read()]);
    expect(stated(r, '2X Ø8 ±0.01')).toMatchObject({
      origin: 'drawing',
      status: 'interpretable',
      basis: 'drawing_reading',
      category: 'diamTolerance',
      value: 0.01,
      labels: ['SimpleHole:1', 'SimpleHole:2'],
      reviewCode: null,
      reason: "2X Ø8 ±0.01 on SimpleHole:1, SimpleHole:2: the model's 2 holes of Ø8 mm.",
    });
    for (const label of ['SimpleHole:1', 'SimpleHole:2']) {
      const hole = r.resolved.instances.find((i) => i.instance.label === label)!;
      expect(hole.requirements).toEqual([
        expect.objectContaining({
          category: 'diamTolerance',
          value: 0.01,
          source: 'auto_detected',
          origin: expect.objectContaining({
            basis: 'drawing_reading',
            stated: '2X Ø8 ±0.01',
          }),
        }),
      ]);
      expect(decision(r, label)).toMatchObject({
        decision: 'add_operation',
        judgedAs: 'Drilling',
      });
    }
    expect(price(r).lines.map((l) => l.process)).toEqual(['Reaming']);
    expect(price(r).lines[0]!.featureBreakdown![0]!.basis).toMatchObject({
      source: 'the drawing',
    });
  });

  it('a fit class is the band of its ISO grade at the diameter: H7 on 8 mm is 15 um, +/-0.0075 mm', () => {
    const r = milled([read({ stated: '2X Ø8 H7', bandMm: null, fit: 'H7' })]);
    expect(stated(r, '2X Ø8 H7')).toMatchObject({
      status: 'interpretable',
      category: 'diamTolerance',
      value: 0.0075,
    });
    const tableless = detectTolerances({
      instances: r.instances,
      records: [],
      callouts: [],
      drawingCallouts: [],
      drawingReading: {
        tolerances: [read({ stated: '2X Ø8 H7', bandMm: null, fit: 'H7' })],
      },
    });
    expect(tableless.detected[0]).toMatchObject({
      status: 'review',
      reviewCode: 'unresolved',
      basis: null,
      featureKeys: [],
    });
  });

  it('a position tolerance stated of holes of one diameter goes on those holes, as the zone it is', () => {
    const r = milled([
      read({
        kind: 'geometric',
        stated: 'position Ø0.05 A B',
        characteristic: 'position',
        bandMm: 0.05,
      }),
    ]);
    expect(stated(r, 'position Ø0.05 A B')).toMatchObject({
      status: 'interpretable',
      category: 'positionTolerance',
      value: 0.05,
      labels: ['SimpleHole:1', 'SimpleHole:2'],
    });
  });

  it('is not placed when the model has another number of such holes, or none: it says both numbers, and nothing is applied', () => {
    const three = milled([read({ stated: '3X Ø8 ±0.01', count: 3 })]);
    expect(stated(three, '3X Ø8 ±0.01')).toMatchObject({
      status: 'review',
      reviewCode: 'not_associated',
      basis: null,
      featureKeys: [],
      reason:
        'The drawing states it of 3 holes of Ø8 mm and the model has 2: enter it on the ones it applies to.',
    });
    const one = milled([read({ stated: 'Ø8 ±0.01', count: 1 })]);
    expect(stated(one, 'Ø8 ±0.01').reason).toBe(
      'The drawing states it of 1 hole of Ø8 mm and the model has 2: enter it on the one it applies to.',
    );
    const none = milled([read({ stated: '2X Ø10 ±0.01', nominalMm: 10 })]);
    expect(stated(none, '2X Ø10 ±0.01').reason).toBe(
      'The model has no hole of Ø10 mm to put it on: enter it on the feature it applies to.',
    );
    for (const r of [three, one, none])
      expect(r.resolved.instances.every((i) => i.requirements.length === 0)).toBe(true);
  });

  it("a hole is that diameter within the tolerance's own band, not beyond it", () => {
    expect(
      stated(
        milled([read({ stated: '2X Ø8.01 ±0.01', nominalMm: 8.01 })]),
        '2X Ø8.01 ±0.01',
      ).status,
    ).toBe('interpretable');
    expect(
      stated(
        milled([read({ stated: '2X Ø8.05 ±0.01', nominalMm: 8.05 })]),
        '2X Ø8.05 ±0.01',
      ).reviewCode,
    ).toBe('not_associated');
  });

  it("a tolerance the drawing ties to no hole is listed to place: a flat face's control, a length", () => {
    const r = milled([
      read({
        kind: 'geometric',
        stated: 'flatness 0.05',
        characteristic: 'flatness',
        nominalMm: null,
        diameter: false,
        bandMm: 0.05,
        count: 1,
      }),
      read({
        stated: '40 ±0.005',
        nominalMm: 40,
        diameter: false,
        bandMm: 0.01,
        count: 1,
      }),
    ]);
    for (const text of ['flatness 0.05', '40 ±0.005'])
      expect(stated(r, text)).toMatchObject({
        status: 'review',
        reviewCode: 'drawing_only',
        basis: null,
        featureKeys: [],
      });
    expect(stated(r, 'flatness 0.05')).toMatchObject({
      category: 'flatness',
      value: 0.05,
    });
    expect(stated(r, '40 ±0.005')).toMatchObject({ category: 'tolerance', value: 0.005 });
    expect(r.resolved.instances.every((i) => i.requirements.length === 0)).toBe(true);
  });

  it('a tolerance the reader was unsure of is never applied, however well it would fit', () => {
    const r = milled([read({ unsure: true })]);
    expect(stated(r, '2X Ø8 ±0.01')).toMatchObject({
      status: 'review',
      reviewCode: 'uncertain_reading',
      basis: null,
      featureKeys: [],
    });
    expect(r.resolved.instances.every((i) => i.requirements.length === 0)).toBe(true);
    expect(price(r).lines).toEqual([]);
  });

  it('the drawing and the model stating different values of one hole decide nothing: both are left for review', () => {
    const r = milled([read()], { records: [diameter('Diameter1@Hole1', 8, 0.05, [1])] });
    expect(stated(r, '2X Ø8 ±0.01')).toMatchObject({
      status: 'review',
      reviewCode: 'duplicate_differs',
    });
    expect(detected(r, 'Diameter1@Hole1')).toMatchObject({
      status: 'review',
      reviewCode: 'duplicate_differs',
    });
    expect(r.resolved.instances.every((i) => i.requirements.length === 0)).toBe(true);
  });

  it("a control frame both drawing readers report is listed once, and the reading's general tolerance is reported where the other has none", () => {
    const drawing = {
      gdt_callouts: [
        { type: 'flatness', tolerance: 0.05 },
        { type: 'parallelism', tolerance: 0.1 },
      ],
      general_tolerances: '',
    };
    const r = milled(
      [
        read({
          kind: 'geometric',
          stated: 'flatness 0.05',
          characteristic: 'flatness',
          nominalMm: null,
          diameter: false,
          bandMm: 0.05,
          count: 1,
        }),
      ],
      { drawing, generalTolerance: 'ISO 2768-mK' },
    );
    expect(r.detection.detected.filter((d) => d.category === 'flatness')).toHaveLength(1);
    expect(r.detection.detected.filter((d) => d.category === 'parallelism')).toHaveLength(
      1,
    );
    expect(r.detection.general).toMatchObject({
      text: 'ISO 2768-mK',
      standard: 'ISO 2768',
      applied: false,
    });
  });

  it('on a casting the same reading is a requirement the casting does not hold: the holes are machined after it', () => {
    const cast = run({
      records: [],
      family: 'sand_cast',
      primaryProcess: 'Sand Casting',
      reading: [read()],
    });
    expect(decision(cast, 'SimpleHole:1')).toMatchObject({
      decision: 'add_operation',
      judgedAs: 'Sand Casting',
    });
    expect(total(cast)).toBeGreaterThan(0);
  });
});

describe("a callout of the drawing's reading that a person confirmed", () => {
  const instances = featureInstances(featureGraph([]).feature_graph_v2);
  const face = instances.find((i) => i.label === 'PlanarFace:1')!;
  const unsure: ReadTolerance = {
    kind: 'size',
    stated: '.130 ±.003',
    characteristic: null,
    nominalMm: 3.302,
    diameter: false,
    bandMm: 0.1524,
    fit: null,
    count: 4,
    unsure: true,
  };
  const detect = (
    confirmed?: {
      stated: string;
      category: 'tolerance' | 'flatness';
      value: number;
      featureKeys: string[];
    }[],
  ) =>
    detectTolerances({
      instances,
      records: [],
      callouts: [],
      drawingCallouts: [],
      drawingReading: { tolerances: [unsure], ...(confirmed ? { confirmed } : {}) },
    }).detected[0]!;

  it('stays flagged, and is a requirement of nothing, until it is confirmed', () => {
    expect(detect()).toMatchObject({
      status: 'review',
      reviewCode: 'uncertain_reading',
      featureKeys: [],
    });
  });

  it('is a requirement on the features it was confirmed on, at the value read or the one the person corrected it to', () => {
    expect(
      detect([
        {
          stated: '.130 ±.003',
          category: 'tolerance',
          value: 0.0762,
          featureKeys: [face.key!],
        },
      ]),
    ).toMatchObject({
      status: 'interpretable',
      reviewCode: null,
      category: 'tolerance',
      value: 0.0762,
      featureKeys: [face.key!],
      labels: ['PlanarFace:1'],
      basis: 'drawing_reading',
    });
    expect(
      detect([
        {
          stated: '.130 ±.003',
          category: 'flatness',
          value: 0.05,
          featureKeys: [face.key!],
        },
      ]),
    ).toMatchObject({ status: 'interpretable', category: 'flatness', value: 0.05 });
    expect(
      detect([
        {
          stated: '.130 ±.003',
          category: 'tolerance',
          value: 0.0762,
          featureKeys: [face.key!],
        },
      ]).reason,
    ).toMatch(/confirmed by a person/);
  });

  it("is looked at again when a feature it was confirmed on is not the part's any more, and is not another callout's confirmation", () => {
    expect(
      detect([
        {
          stated: '.130 ±.003',
          category: 'tolerance',
          value: 0.0762,
          featureKeys: [face.key!, 'Slot:99'],
        },
      ]),
    ).toMatchObject({ status: 'review', reviewCode: 'uncertain_reading' });
    expect(
      detect([
        {
          stated: '.250 ±.003',
          category: 'tolerance',
          value: 0.0762,
          featureKeys: [face.key!],
        },
      ]),
    ).toMatchObject({ status: 'review', reviewCode: 'uncertain_reading' });
  });

  it('becomes a requirement of the feature, as any tolerance the drawing states', () => {
    const detection = detectTolerances({
      instances,
      records: [],
      callouts: [],
      drawingCallouts: [],
      drawingReading: {
        tolerances: [unsure],
        confirmed: [
          {
            stated: '.130 ±.003',
            category: 'tolerance',
            value: 0.0762,
            featureKeys: [face.key!],
          },
        ],
      },
    });
    const resolved = resolveFeatureRequirements({
      instances,
      manual: [],
      policy: AUTO,
      callouts: [],
      detection,
    });
    expect(
      resolved.instances.find((i) => i.instance.label === 'PlanarFace:1')!.requirements,
    ).toEqual([
      expect.objectContaining({
        category: 'tolerance',
        value: 0.0762,
        source: 'auto_detected',
      }),
    ]);
  });
});
