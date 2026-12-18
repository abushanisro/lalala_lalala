import { join } from 'path';
import {
  detectTolerances,
  type ReadTolerance,
} from '../../../modules/bom-items/costing/shared/tolerance/auto-detect';
import { featureInstances } from '../../../modules/bom-items/costing/shared/tolerance/feature-tolerances';
import { resolveOperationLinks } from '../../../modules/bom-items/costing/shared/tolerance/machining-need';
import {
  resolvePmiRecords,
  type PmiReviewRow,
} from '../../../modules/bom-items/costing/shared/tolerance/pmi-records';
import {
  resolveCapabilityTable,
  resolveIsoTable,
} from '../../../modules/bom-items/costing/shared/tolerance/process-capability';
import { DfmService } from '../../../modules/dfm/dfm.service';
import {
  modelToleranceChecks,
  modelTolerances,
} from '../../../modules/dfm/model-tolerances';
import type { CapabilityReference } from '../../../modules/dfm/capability-checks';
import type { PartDfm } from '../../../modules/cost-studio/part-dfm';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { readCsv } = require('../../../../migrations/scripts/lib/memory-machine-seed.js');
const MEM = join(__dirname, '../../../../../memory');
const REF: CapabilityReference = {
  capability: resolveCapabilityTable(
    readCsv(join(MEM, 'machining/lookup/tblGtolProcessCapabilities.csv')).rows,
  ),
  iso: resolveIsoTable(
    readCsv(join(MEM, 'Standards/lookup/iso286_standard_tolerances.csv')).rows,
  ),
  links: resolveOperationLinks(
    readCsv(join(MEM, 'machining/lookup/operation_capability_process.csv')).rows,
  ),
};

const GRAPH_V2 = {
  features: [
    {
      id: 'h10',
      feature_type: 'SimpleHole',
      diameter_mm: 10,
      occurrences: [
        { face_ids: [3, 4], source_face_stable_ids: ['a', 'b'] },
        { face_ids: [5, 6], source_face_stable_ids: ['c', 'd'] },
      ],
    },
    {
      id: 'h20',
      feature_type: 'SimpleHole',
      diameter_mm: 20,
      occurrences: [{ face_ids: [7, 8], source_face_stable_ids: ['e', 'f'] }],
    },
    {
      id: 'p1',
      feature_type: 'PlanarFace',
      occurrences: [{ face_ids: [9], source_face_stable_ids: ['g'], extent_mm: 80 }],
    },
  ],
};

const diameter = (
  id: string,
  faces: number[],
  nominal: number,
  band: number,
  over: Record<string, unknown> = {},
) => ({
  id,
  annotation_ref: id,
  record_type: 'dimension',
  dimension_type: 'diameter',
  nominal: { value: nominal, unit: 'mm' },
  tolerance: { lower_mm: 0, upper_mm: band, min_mm: nominal, max_mm: nominal + band },
  source: 'native_pmi',
  validation: { status: 'verified', automation_ready: true },
  feature_ref: { face_ids: faces, association: 'the faces of the dimension' },
  ...over,
});
const flatness = (id: string, zone: number) => ({
  id,
  annotation_ref: id,
  record_type: 'gdt',
  characteristic: 'flatness',
  zone: { value: zone, unit: 'mm' },
  source: 'native_pmi',
  validation: { status: 'verified', automation_ready: true },
  feature_ref: { face_ids: [9], association: 'the toleranced face' },
});

const detect = (
  records: unknown[],
  reading: ReadTolerance[] = [],
  reviews: PmiReviewRow[] = [],
) => {
  const graph = {
    feature_graph_v2: GRAPH_V2,
    pmi: { records, source: { file_sha256: 'sha' } },
  };
  const instances = featureInstances(GRAPH_V2);
  return {
    instances,
    detection: detectTolerances({
      instances,
      records: resolvePmiRecords(graph, reviews),
      callouts: [],
      drawingCallouts: [],
      drawingReading: { tolerances: reading },
    }),
  };
};
const judge = (
  records: unknown[],
  reading: ReadTolerance[] = [],
  reviews: PmiReviewRow[] = [],
) => {
  const { instances, detection } = detect(records, reading, reviews);
  const mt = modelTolerances(detection, instances);
  return { mt, ...modelToleranceChecks(mt, 'Stock Machining', REF, true) };
};
const readTol = (t: Partial<ReadTolerance>): ReadTolerance => ({
  kind: 'size',
  stated: '2X Ø10 +0.015/0',
  characteristic: null,
  nominalMm: 10,
  diameter: true,
  bandMm: 0.015,
  fit: null,
  count: 2,
  unsure: false,
  ...t,
});

describe("3D DFM: the model's own PMI tolerances against the process", () => {
  it("a verified diameter finer than the process holds is a verified finding on the hole's faces, with what can finish it", () => {
    const r = judge([diameter('D1', [3, 4, 5, 6], 10, 0.015)]);
    expect(r.checks).toEqual([
      expect.objectContaining({
        check: 'ToleranceCapability',
        path: '3d',
        status: 'failed',
      }),
    ]);
    expect(r.findings).toHaveLength(1);
    const f = r.findings[0]!;
    expect(f).toMatchObject({
      path: '3d',
      severity: 'minor',
      confidence: 'verified',
      faces: [3, 4, 5, 6],
    });
    expect(f.title).toBe('2X Ø10 10 to 10.015: finer than Stock Machining holds');
    expect(f.evidence).toEqual([
      {
        source: 'cad_pmi',
        ref: 'PMI D1 on SimpleHole:1, SimpleHole:2',
        says: 'Ø10 10 to 10.015',
        knowledge: 'verified',
      },
    ]);
    expect(f.recommendation).toMatch(/Reaming|Boring|Grind/);
  });

  it('one record on features of different sizes is graded at each size apart', () => {
    const r = judge([diameter('D2', [3, 4, 7, 8], 10, 0.5)]);
    expect(r.mt.tolerances.map((t) => [t.id, t.sizeMm, t.count])).toEqual([
      ['PMI D2 (1)', 10, 1],
      ['PMI D2 (2)', 20, 1],
    ]);
  });

  it('a flatness on a face the process holds passes', () => {
    const r = judge([flatness('F1', 1)]);
    expect(r.findings).toEqual([]);
    expect(r.checks[0]).toMatchObject({
      status: 'passed',
      detail: expect.stringMatching(/^1 of 1 judged against Stock Machining: 1 held/),
    });
    expect(r.mt.tolerances[0]).toMatchObject({
      category: 'flatness',
      on: 'other',
      sizeMm: 80,
    });
  });

  it('a value decoded from drawn text and not approved is never judged: it is listed as waiting for an engineer', () => {
    const decoded = diameter('D3', [3, 4, 5, 6], 10, 0.015, {
      source: 'decoded_graphics',
      validation: { status: 'decoded_unverified' },
      fingerprint: 'fp',
    });
    const r = judge([decoded]);
    expect(r.findings).toEqual([]);
    expect(r.checks[0]).toMatchObject({
      status: 'not_evaluated',
      detail:
        "None of the model's 1 PMI record is a verified tolerance on a detected feature; 1 listed under missing information.",
    });
    expect(r.mt.missing).toEqual([
      expect.objectContaining({
        what: 'PMI Ø10 10 to 10.015 (D3)',
        kind: 'unsure',
        path: '3d',
        holds: ['ToleranceCapability'],
      }),
    ]);
  });

  it('a decoded value an engineer approved for this file is judged, and says so', () => {
    const decoded = diameter('D4', [3, 4, 5, 6], 10, 0.015, {
      source: 'decoded_graphics',
      validation: { status: 'decoded_unverified' },
      fingerprint: 'fp',
    });
    const review: PmiReviewRow = {
      recordKey: 'D4',
      scope: 'record',
      decision: 'approved',
      recordFingerprint: 'fp',
      fileSha256: 'sha',
      reviewerId: 'u',
      reviewerEmail: null,
      reviewedAt: '2026-12-15',
      approvedValues: {},
      decodedStatus: 'decoded_unverified',
      basis: 'engineering_drawing',
      notes: null,
      supersededAt: null,
    };
    const r = judge([decoded], [], [review]);
    expect(r.findings[0]!.evidence[0]!.ref).toBe(
      'PMI D4 on SimpleHole:1, SimpleHole:2, approved by an engineer',
    );
    expect(r.findings[0]!.confidence).toBe('verified');
  });

  it("the drawing's reading of the same requirement on the same holes is left to the model; a different value is a conflict", () => {
    const agree = judge([diameter('D1', [3, 4, 5, 6], 10, 0.015)], [readTol({})]);
    expect([...agree.mt.coveredReadings]).toEqual([0]);
    const differ = judge(
      [diameter('D1', [3, 4, 5, 6], 10, 0.015)],
      [readTol({ stated: '2X Ø10 +0.03/0', bandMm: 0.03 })],
    );
    expect([...differ.mt.coveredReadings]).toEqual([]);
    expect(differ.mt.missing).toEqual([expect.objectContaining({ kind: 'conflict' })]);
    expect(differ.findings).toEqual([]);
  });

  it('basic dimensions and datums are not requirements and are not listed', () => {
    const r = judge([diameter('B1', [3, 4], 10, 0.015, { basic: true })]);
    expect(r.mt.missing).toEqual([]);
    expect(r.checks[0]!.status).toBe('not_evaluated');
  });
});

describe("a part's report with the model's PMI", () => {
  const MODEL: PartDfm = {
    engine: 'machining',
    judged: true,
    passed: 0,
    notJudged: [],
    notes: [],
    issues: [],
    outcomes: [],
  };
  const VIEW = {
    source: 'part',
    reader: '6',
    machining: null,
    notes: [],
    finish: null,
    readAt: null,
    unsure: [],
    questions: [],
    features: [],
    material: null,
    generalTolerance: 'ISO 2768-mK',
    shape: null,
    holes: [{ diameterMm: 10, depthMm: 16, count: 2, thread: null, face: 'top' }],
    tolerances: [readTol({})],
  };
  it("judges the requirement once, as the model's verified value, and the drawing path keeps what only it states", async () => {
    const { instances, detection } = detect(
      [diameter('D1', [3, 4, 5, 6], 10, 0.015)],
      [readTol({})],
    );
    const service = new DfmService(
      { get: async () => ({ reference: REF, missing: [] }) } as never,
      { reference: async () => null } as never,
      {
        matchStated: async () => ({ found: 'in_process', reason: 'held', options: [] }),
      } as never,
      {
        findOne: async () => ({
          fileStepPath: 'p/part.step',
          featureGraph: { feature_graph_v2: GRAPH_V2 },
          scenarioOverrides: { processGroup: 'Stock Machining' },
        }),
      } as never,
      {
        drawingReadingView: async () => VIEW,
        get: async () => ({
          detection,
          instances: instances.map((instance) => ({ instance, requirements: [] })),
        }),
      } as never,
      { forPart: async () => MODEL } as never,
      { check: async () => null } as never,
    );
    const { report } = await service.partReport('I1', { userId: 'u', token: 't' });
    expect(
      report.findings
        .filter((f) => f.check === 'ToleranceCapability')
        .map((f) => [f.path, f.confidence]),
    ).toEqual([['3d', 'verified']]);
    expect(
      report.checks
        .filter((c) => c.check === 'ToleranceCapability')
        .map((c) => [c.path, c.status]),
    ).toEqual([
      ['2d', 'not_evaluated'],
      ['3d', 'failed'],
    ]);
  });
});
