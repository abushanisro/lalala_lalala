import { COPILOT_SYSTEM_PROMPT } from '../../../modules/copilot/copilot.prompt';
import {
  COPILOT_TOOLS,
  CopilotToolRunner,
  ResultCache,
  copilotTools,
  fitToBudget,
  type ToolContext,
} from '../../../modules/copilot/copilot.tools';
import {
  blankComparisonForModel,
  blankFaceGroups,
  camTimesForModel,
  inspectionGroups,
  inspectionPlanForModel,
  measuredTimesForModel,
  setupsOf,
} from '../../../modules/copilot/part-reads';

import type { StoredNcProgram } from '../../../modules/bom-items/costing/cam/cam-time';
import type { BlankCostComparison } from '../../../modules/bom-items/costing/near-net/near-net-blank';
import type { BlankModelView } from '../../../modules/bom-items/services/blank-model.service';
import type {
  ItemTimeActuals,
  TimeAccuracyReport,
} from '../../../modules/bom-items/services/time-actuals.service';
import type { InspectionPlan } from '../../../modules/inspection-plan/inspection-plan.service';

const FROM_STOCK = {
  startsFrom: 'Round bar 110 mm x 150 mm',
  boughtKg: 5.1,
  materialCost: 10.2,
  removedKg: 3.3,
  processCost: 20.05,
  cycleTimeMin: 31.7,
  setups: 2,
  totalCost: 30.25,
};
const COMPARISON: BlankCostComparison = {
  currency: 'INR',
  currencySymbol: '₹',
  fromBlank: {
    startsFrom: 'Blank model forging.step',
    boughtKg: 2.4,
    materialCost: 4.8,
    removedKg: 0.6,
    processCost: 12.5,
    cycleTimeMin: 18.2,
    setups: 2,
    totalCost: 17.3,
  },
  fromStock: FROM_STOCK,
  saving: {
    totalCost: 12.95,
    materialCost: 5.4,
    processCost: 7.55,
    cycleTimeMin: 13.5,
    removedKg: 2.7,
  },
  blank: {
    fileName: 'forging.step',
    blankVolumeMm3: 305_000,
    partVolumeMm3: 229_000,
    removedVolumeMm3: 76_000,
    faces: { asSupplied: 1, allowance: 3, cutFromSolid: 0, notRead: 2 },
    allowanceMm: { min: 1.5, mean: null, max: 3 },
    priceBasis:
      "The blank is priced as its material by its weight: a forging's own price is not on file.",
  },
};
const face = (face_id: number, state: string) => ({
  face_id,
  stable_face_id: null,
  surface: 'plane',
  area_mm2: 1,
  state,
  allowance_mm: null,
  stock_mm: null,
});
const VIEW = {
  fileName: 'forging.step',
  comparedAt: 't',
  faces: null,
  comparison: {
    comparison_version: 'near-net-2',
    aligned: true,
    misalignment: null,
    target_volume_mm3: 229_000,
    source_volume_mm3: 305_000,
    faces: [
      face(0, 'as_supplied'),
      face(1, 'allowance'),
      face(4, 'not_read'),
      face(2, 'allowance'),
      face(5, 'not_read'),
      face(3, 'allowance'),
    ],
  },
} as unknown as BlankModelView;

const ACCURACY = {
  measurements: 2,
  meanDeviationPct: 3.5,
  meanAbsDeviationPct: 8,
  within10Pct: 1,
  within20Pct: 2,
  estimatedSec: 200,
  actualSec: 190,
};
const measured = {
  id: 'm',
  operation: 'Rough Milling',
  machineClass: '3_axis_mill',
  machineName: 'Mill A',
  estimatedSec: 120,
  actualSec: 110,
  deviationPct: 9.1,
  source: 'machine_log',
  partsMeasured: null,
  measuredOn: '2026-12-02',
  shopMachine: null,
  note: 'second shift',
  location: 'India',
  batchSize: 50,
  createdAt: 't',
};
const TIMES = {
  lines: [
    {
      operation: 'Rough Milling',
      machineClass: '3_axis_mill',
      machineName: 'Mill A',
      estimatedSec: 120,
      measured,
      deviationPct: 9.1,
      measurements: 2,
    },
  ],
  measurements: [measured, { ...measured, id: 'n' }],
  accuracy: ACCURACY,
} as unknown as ItemTimeActuals;
const NO_TIMES = {
  lines: [
    {
      operation: 'Rough Milling',
      machineClass: '3_axis_mill',
      machineName: 'Mill A',
      estimatedSec: 120,
      measured: null,
      deviationPct: null,
      measurements: 0,
    },
  ],
  measurements: [],
  accuracy: null,
} as unknown as ItemTimeActuals;
const CAM: StoredNcProgram[] = [
  {
    file_name: 'drawing-setup-2.nc',
    kind: 'mill',
    machine: { name: '3 Axis Mill' },
    result: {
      total_s: 750,
      complete: true,
      operations: [{ label: 'DRILL D10', total_s: 90, holes: 4 }],
    },
  },
  {
    file_name: 'drawing-setup-1.nc',
    kind: 'mill',
    machine: { name: '3 Axis Mill' },
    result: {
      total_s: 10404,
      complete: true,
      operations: [{ label: 'ROUGH POCKET', total_s: 10000 }],
      generated: { unreachedPct: 2.5 },
    },
  },
];
const STUDY = {
  parts: 4,
  overall: ACCURACY,
  byMachineClass: [{ key: '3_axis_mill', ...ACCURACY }],
  byOperation: [{ key: 'Rough Milling', ...ACCURACY }],
} as TimeAccuracyReport;
const NO_STUDY = {
  parts: 0,
  overall: null,
  byMachineClass: [],
  byOperation: [],
} as TimeAccuracyReport;

const gauge = (
  verdict: string,
  instrument: string | null,
  accuracyUm: number | null,
  ratio: number | null,
) => ({
  verdict,
  instrument,
  accuracyUm,
  ratio,
  reason: `${instrument ?? 'Nothing'}: ${verdict}`,
  basis: 'rule',
  source: instrument ? 'maker' : null,
});
const check = (
  label: string,
  featureType: string,
  faceIds: number[],
  category: string,
  value: number,
  g: ReturnType<typeof gauge>,
  sizeMm = 10,
) => ({
  featureKey: label,
  label,
  featureType,
  faceIds,
  sizeMm,
  category,
  value,
  unit: category === 'roughness' ? 'um' : 'mm',
  requirementSource: 'entered',
  toleranceUm: value * 2000,
  measures: 'bore',
  gauge: g,
});
const PLAN = {
  checks: [
    check(
      'Simple hole 1',
      'SimpleHole',
      [2],
      'diamTolerance',
      0.005,
      gauge('recommended', 'Air gauge', 0.5, 20),
      8,
    ),
    check(
      'Flat face 1',
      'PlanarFace',
      [0],
      'flatness',
      0.002,
      gauge('none', 'Coordinate measuring machine', 2.1, 1.9),
    ),
    check(
      'Simple hole 2',
      'SimpleHole',
      [3],
      'diamTolerance',
      0.005,
      gauge('recommended', 'Air gauge', 0.8, 12.5),
      40,
    ),
    check(
      'Thread 1',
      'ThreadedHole',
      [],
      'roughness',
      0.8,
      gauge('not_covered', null, null, null),
    ),
  ],
  instruments: [
    { instrument: 'Air gauge', checks: 2, needsStudy: 0 },
    { instrument: 'Coordinate measuring machine', checks: 1, needsStudy: 0 },
  ],
  summary: { recommended: 2, review: 0, none: 1, notCovered: 1 },
  rule: { recommended: 10, review: 4, basis: 'Ten to one; four to one with a study.' },
  missing: null,
} as unknown as InspectionPlan;

describe('what a chat reads of a part beside its cost', () => {
  it('gives a route its setups, and its machines with theirs where the engines give them', () => {
    expect(
      setupsOf({
        setupCount: 5,
        setupsByMachine: [
          { machineClass: '3_axis_mill', label: '3 Axis Mill', setups: 4 },
          { machineClass: '4_axis_mill', label: '', setups: 1 },
        ],
      }),
    ).toEqual({
      setups: 5,
      setupsByMachine: [
        { machine: '3 Axis Mill', setups: 4 },
        { machine: '4_axis_mill', setups: 1 },
      ],
    });
    expect(setupsOf({ setupCount: 2 })).toEqual({ setups: 2 });
    expect(setupsOf({ setupCount: null, setupsByMachine: [] })).toEqual({});
  });

  it('numbers the kinds of face a blank leaves the same way on every part, and gives none for a blank that was not compared', () => {
    expect(blankFaceGroups(VIEW).map((g) => [g.id, g.state, g.faces])).toEqual([
      ['b1', 'as_supplied', [0]],
      ['b2', 'allowance', [1, 2, 3]],
      ['b4', 'not_read', [4, 5]],
    ]);
    expect(
      blankFaceGroups({ comparison: { ...VIEW.comparison, aligned: false } as never }),
    ).toEqual([]);
    expect(blankFaceGroups({ comparison: null })).toEqual([]);
    expect(blankFaceGroups(null)).toEqual([]);
  });

  it('says how the blank compares in words, so a blank that costs more is never read as a saving', () => {
    const read = blankComparisonForModel(COMPARISON, VIEW, (value) => value);
    expect(read).toMatchObject({
      hasBlank: true,
      costedFromTheBlank: true,
      currency: 'INR',
      fromBlank: { material: 4.8, machiningAndWhatFollows: 12.5, costPerPart: 17.3 },
      fromStock: { costPerPart: 30.25 },
    });
    expect(read).toHaveProperty('theBlankAgainstStock', {
      costPerPart: '12.95 less from the blank',
      material: '5.4 less from the blank',
      machiningAndWhatFollows: '7.55 less from the blank',
      timeOnTheMachines: '13.5 min less from the blank',
      machinedOffKg: '2.7 kg less from the blank',
    });
    expect(read).toMatchObject({
      blank: {
        faces: [
          { id: 'b1', faces: 1 },
          { id: 'b2', faces: 3 },
          { id: 'b4', faces: 2 },
        ],
        blankVolumeCm3: 305,
        machinedOffCm3: 76,
      },
    });
    expect(read).toHaveProperty('blank.stockOnTheMachinedFacesMm', {
      least: 1.5,
      greatest: 3,
    });

    const dearer = blankComparisonForModel(
      {
        ...COMPARISON,
        saving: {
          totalCost: -1.25,
          materialCost: -4,
          processCost: 2.75,
          cycleTimeMin: 0,
          removedKg: null,
        },
      },
      VIEW,
      (value) => `Rs ${value.toFixed(2)}`,
    );
    expect(dearer).toHaveProperty('theBlankAgainstStock', {
      costPerPart: 'Rs 1.25 more from the blank',
      material: 'Rs 4.00 more from the blank',
      machiningAndWhatFollows: 'Rs 2.75 less from the blank',
      timeOnTheMachines: 'the same',
    });
  });

  it('gives the cost from stock and the reason when the part has no blank or its blank could not be used', () => {
    const fromStock: BlankCostComparison = {
      currency: null,
      currencySymbol: null,
      fromBlank: null,
      fromStock: FROM_STOCK,
      saving: null,
      blank: null,
    };
    expect(
      blankComparisonForModel(
        fromStock,
        { fileName: null, comparison: null },
        (value) => value,
      ),
    ).toMatchObject({
      hasBlank: false,
      costedFromTheBlank: false,
      currency: 'USD',
      why: 'The part has no blank model attached: it is costed from stock.',
      fromStock: { costPerPart: 30.25 },
    });
    const unusable = blankComparisonForModel(
      fromStock,
      {
        fileName: 'export.step',
        comparison: { aligned: false, misalignment: null } as never,
      },
      (value) => value,
    );
    expect(unusable).toHaveProperty(
      'why',
      "The part's blank model (export.step) could not be used: it is not in one coordinate frame with the part's own model, or the two could not be compared. The part is costed from stock.",
    );
    expect(
      blankComparisonForModel(
        fromStock,
        {
          fileName: 'export.step',
          comparison: {
            aligned: false,
            misalignment: 'The blank does not enclose the part.',
          } as never,
        },
        (value) => value,
      ),
    ).toHaveProperty(
      'why',
      "The part's blank model (export.step) could not be used: The blank does not enclose the part. The part is costed from stock.",
    );
    expect(unusable).not.toHaveProperty('theBlankAgainstStock');
  });

  it('states an accuracy only of measurements on record, and says so when there are none', () => {
    const read = measuredTimesForModel(TIMES, STUDY);
    expect(read).toHaveProperty('operations', [
      {
        operation: 'Rough Milling',
        machine: 'Mill A',
        estimatedSeconds: 120,
        measured: {
          seconds: 110,
          from: "the machine's log",
          on: '2026-12-02',
          note: 'second shift',
        },
        deviationPct: 9.1,
        measurements: 2,
      },
    ]);
    expect(read).toMatchObject({
      thisPart: { measurements: 2, estimatesWithin10Pct: 1, estimatesWithin20Pct: 2 },
      everyMeasuredPartOfTheOrganization: {
        parts: 4,
        byMachineClass: [{ of: '3_axis_mill' }],
        byOperation: [{ of: 'Rough Milling' }],
      },
      note: expect.stringMatching(/say how many measurements it rests on/),
    });

    expect(measuredTimesForModel(NO_TIMES, STUDY)).toMatchObject({
      thisPart: null,
      everyMeasuredPartOfTheOrganization: { parts: 4 },
      note: expect.stringMatching(
        /^No cycle time of this part has been measured\. The accuracy given is of the organization's other measured parts, not of this one\./,
      ),
    });

    for (const study of [NO_STUDY, null]) {
      expect(measuredTimesForModel(NO_TIMES, study)).toMatchObject({
        thisPart: null,
        everyMeasuredPartOfTheOrganization: null,
        note: expect.stringMatching(/State no accuracy figure and no percentage\./),
      });
    }
  });

  it('groups the checks of one requirement and one instrument, at the coarsest accuracy and the least ratio among them', () => {
    const groups = inspectionGroups(PLAN);
    expect(
      groups.map((g) => [
        g.id,
        g.features,
        g.count,
        g.required,
        g.instrument,
        g.accuracyUm,
        g.ratio,
        g.verdict,
        g.places,
      ]),
    ).toEqual([
      [
        'i1',
        'Simple Hole',
        2,
        'diamTolerance 0.005 mm',
        'Air gauge',
        0.8,
        12.5,
        'recommended',
        [[2], [3]],
      ],
      [
        'i2',
        'Flat face 1',
        1,
        'flatness 0.002 mm',
        'Coordinate measuring machine',
        2.1,
        1.9,
        'none',
        [[0]],
      ],
      ['i3', 'Thread 1', 1, 'roughness 0.8 um', null, null, null, 'not_covered', []],
    ]);
    const read = inspectionPlanForModel(PLAN, groups);
    expect(read).toHaveProperty('checks.2', {
      id: 'i3',
      features: 'Thread 1',
      count: 1,
      required: 'roughness 0.8 um',
      requirementFrom: 'entered',
      instrument: null,
      verdict: 'not_covered',
      why: 'Nothing: not_covered',
      placesInThe3DModel: 0,
    });
    expect(read).toHaveProperty('tolerances', {
      withARecommendedInstrument: 2,
      toBeProvenByAGaugeStudy: 0,
      withNoInstrumentFineEnough: 1,
      ofAKindNoInstrumentMeasures: 1,
    });
    expect(read).toHaveProperty('instrumentsNeeded', [
      { instrument: 'Air gauge', checks: 2 },
      { instrument: 'Coordinate measuring machine', checks: 1 },
    ]);
  });

  it('names no instrument for a part with no tolerance, or when the catalogue is not on file', () => {
    const empty: InspectionPlan = { ...PLAN, checks: [], instruments: [] };
    expect(inspectionPlanForModel(empty, [])).toMatchObject({
      planned: true,
      checks: [],
      note: expect.stringMatching(
        /^No tolerance is on the part's features.*Name no instrument\./,
      ),
    });
    expect(
      inspectionPlanForModel({ ...empty, missing: 'The gauge rule is not on file.' }, []),
    ).toEqual({
      planned: false,
      why: 'The gauge rule is not on file.',
      note: expect.stringContaining('Name no instrument'),
    });
  });
});

describe("the copilot of the part's page reads them with the inputs being viewed", () => {
  function runner() {
    const ctx = {
      item: {},
      bomItemId: 'I1',
      userId: 'u',
      organizationId: 'org-1',
      accessToken: 't',
      location: 'India',
      batchSize: 50,
      productionLifeYears: 5,
      conversationId: 'c',
      turn: 1,
      memoryWritesAllowed: false,
    } as unknown as ToolContext;
    const route = (routeId: string, over: Record<string, unknown>) => ({
      routeId,
      routeLabel: routeId,
      isFeasible: true,
      dataComplete: true,
      dataGaps: [],
      totalCost: 3,
      totalProcessCost: 2,
      cycleTimes: { totalMin: 9 },
      warnings: [],
      ...over,
    });
    const costing = {
      blankCostComparison: jest.fn(() => Promise.resolve(COMPARISON)),
      getRouteComparison: jest.fn(() =>
        Promise.resolve({
          currency: 'INR',
          recommendedRouteId: 'four',
          routes: [
            route('five', { setupCount: 2 }),
            route('three-four', {
              setupCount: 5,
              setupsByMachine: [
                { machineClass: '3_axis_mill', label: '3 Axis Mill', setups: 4 },
                { machineClass: '4_axis_mill', label: '4 Axis Mill', setups: 1 },
              ],
            }),
          ],
        }),
      ),
      getCostSummary: jest.fn(() =>
        Promise.resolve({
          currency: 'INR',
          costStatus: 'complete',
          totalCost: 17.3,
          setupCount: 2,
          nearNetBlank: COMPARISON.blank,
          processLines: [],
          warnings: [],
        }),
      ),
    };
    const reads = {
      blankModels: { get: jest.fn(() => Promise.resolve(VIEW)) },
      timeActuals: {
        forItem: jest.fn(() => Promise.resolve(TIMES)),
        study: jest.fn(() => Promise.resolve(STUDY)),
        camPrograms: jest.fn(() => Promise.resolve(CAM)),
      },
      inspection: { plan: jest.fn(() => Promise.resolve(PLAN)) },
    };
    const run = new CopilotToolRunner(
      ctx,
      costing as never,
      {} as never,
      {} as never,
      new ResultCache(),
      {} as never,
      reads as never,
    );
    const read = async (name: string) => {
      const outcome = await run.run(name, {});
      expect(outcome.isError).toBe(false);
      return JSON.parse(outcome.content) as Record<string, unknown>;
    };
    return { read, run, costing, reads };
  }

  it("compares the blank with stock at the batch, the factory and the production life the user is viewing, in numbers of the quote's currency", async () => {
    const { read, costing, reads } = runner();
    const blank = await read('get_blank_comparison');
    expect(costing.blankCostComparison).toHaveBeenCalledWith(
      'I1',
      'u',
      't',
      50,
      'India',
      5,
    );
    expect(reads.blankModels.get).toHaveBeenCalledWith('I1', 'u', 't');
    expect(blank).toMatchObject({
      currency: 'INR',
      fromBlank: { costPerPart: 17.3 },
      fromStock: { costPerPart: 30.25 },
      theBlankAgainstStock: { costPerPart: '12.95 less from the blank' },
    });
    await read('get_blank_comparison');
    expect(costing.blankCostComparison).toHaveBeenCalledTimes(1);
  });

  it("reads the measured times and the inspection plan as the user, and still gives the part's times when the study cannot be read", async () => {
    const { read, reads } = runner();
    expect(await read('get_measured_times')).toMatchObject({
      thisPart: { measurements: 2 },
      everyMeasuredPartOfTheOrganization: { parts: 4 },
      camTimes: {
        programs: [{ program: 'drawing-setup-1.nc' }, { program: 'drawing-setup-2.nc' }],
      },
    });
    expect(reads.timeActuals.forItem).toHaveBeenCalledWith('I1', 't');
    expect(reads.timeActuals.camPrograms).toHaveBeenCalledWith('I1', 't');
    reads.timeActuals.camPrograms.mockRejectedValueOnce(new Error('down'));
    expect(await read('get_measured_times')).toMatchObject({
      thisPart: { measurements: 2 },
      camTimes: expect.stringContaining('no NC program'),
    });
    reads.timeActuals.study.mockRejectedValue(new Error('down'));
    expect(await read('get_measured_times')).toMatchObject({
      thisPart: { measurements: 2 },
      everyMeasuredPartOfTheOrganization: null,
    });
    expect(await read('get_inspection_plan')).toMatchObject({
      checks: [
        { id: 'i1', instrument: 'Air gauge' },
        { id: 'i2', instrument: 'Coordinate measuring machine' },
        { id: 'i3', instrument: null },
      ],
    });
    expect(reads.inspection.plan).toHaveBeenCalledWith('I1', 't');
  });

  it("gives every route its setups, a route over two machines each machine's, and says on the cost summary that the part is machined from its blank", async () => {
    const { read } = runner();
    const compared = await read('get_route_comparison');
    expect(compared).toMatchObject({
      routes: [
        { routeId: 'five', setups: 2 },
        {
          routeId: 'three-four',
          setups: 5,
          setupsByMachine: [
            { machine: '3 Axis Mill', setups: 4 },
            { machine: '4 Axis Mill', setups: 1 },
          ],
        },
      ],
    });
    expect(compared).not.toHaveProperty('routes.0.setupsByMachine');
    expect(await read('get_cost_summary')).toMatchObject({
      setups: 2,
      machinedFromItsBlank: 'forging.step',
    });
  });

  it('tells a failed read to the model as an error it can say, never as an empty answer', async () => {
    const { run, reads } = runner();
    reads.inspection.plan.mockRejectedValue(new Error('the data API is down'));
    const outcome = await run.run('get_inspection_plan', {});
    expect(outcome.isError).toBe(true);
    expect(JSON.parse(outcome.content)).toEqual({
      error: 'The platform could not compute this result right now.',
    });
  });

  it('offers the three reads before the one write tool, and tells the model to answer each from its tool', () => {
    expect(
      copilotTools(false)
        .map((t) => t.name)
        .slice(-3),
    ).toEqual(['get_blank_comparison', 'get_measured_times', 'get_inspection_plan']);
    expect(COPILOT_TOOLS.at(-1)?.name).toBe('update_preferences');
    expect(
      COPILOT_TOOLS.find((t) => t.name === 'get_route_comparison')?.description,
    ).toMatch(/a route over two machines gives each machine with the setups it takes/);
    expect(COPILOT_SYSTEM_PROMPT).toMatch(
      /Never count setups or choose a machine yourself\./,
    );
    expect(COPILOT_SYSTEM_PROMPT).toMatch(
      /never state a saving, a stock or an allowance no tool returned/,
    );
    expect(COPILOT_SYSTEM_PROMPT).toMatch(
      /never state an accuracy or a percentage of your own, whatever figure the user quotes/,
    );
    expect(COPILOT_SYSTEM_PROMPT).toMatch(
      /Never name an instrument, an accuracy or a rule no tool returned\./,
    );
  });

  it('gives the CAM times: each program with where it came from and its simulated time, written as the chat writes a time', () => {
    const cam = fitToBudget({ camTimes: camTimesForModel(CAM) });
    expect(JSON.parse(cam)).toEqual({
      camTimes: {
        programs: [
          {
            program: 'drawing-setup-1.nc',
            kind: 'mill',
            from: expect.stringContaining("planned from the part's 2D drawing"),
            timedOn: '3 Axis Mill',
            time: '2.89 h',
            materialNotReachedPct: 2.5,
          },
          {
            program: 'drawing-setup-2.nc',
            kind: 'mill',
            from: expect.stringContaining("planned from the part's 2D drawing"),
            timedOn: '3 Axis Mill',
            time: '12.5 min',
          },
        ],
        setsTheMachiningCost: expect.stringMatching(
          /^Yes: the mill programs drawing-setup-1\.nc, drawing-setup-2\.nc time/,
        ),
      },
    });
    expect(camTimesForModel([])).toBeNull();
    const uploaded = camTimesForModel([
      { file_name: 'OP10.nc', kind: 'mill', result: { total_s: 45, complete: false } },
    ]);
    expect(uploaded).toMatchObject({
      programs: [
        {
          program: 'OP10.nc',
          from: "the shop's own program, uploaded",
          seconds: 45,
          complete: false,
        },
      ],
      setsTheMachiningCost: expect.stringMatching(/^No:/),
    });
  });
});
