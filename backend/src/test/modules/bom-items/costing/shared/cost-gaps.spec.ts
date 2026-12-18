import {
  costGapsOf,
  unmeasuredFeaturesGap,
} from '../../../../../modules/bom-items/costing/shared/core/cost-gaps';
import { noCostFeatureLine } from '../../../../../modules/bom-items/costing/shared/core/engine-kernel';

const line = (over: Record<string, unknown> = {}) => ({
  process: 'Turning',
  machineClass: '2_axis_lathe',
  cycleTimeMin: 2.5,
  setupTimeMin: 30,
  totalCost: 120,
  rateSource: 'mhr_database',
  ...over,
});
const priced = {
  materialGrade: 'Generic Aluminum, ANSI 6061',
  materialCost: 210,
  materialSource: 'db',
  scenarioReady: true,
};

describe('costGapsOf: only what a quote leaves uncosted', () => {
  it('a fully costed quote has none, whatever its warnings say', () => {
    expect(
      costGapsOf({
        ...priced,
        processLines: [line(), line({ process: 'Inspection', setupTimeMin: 0 })],
        warnings: [
          'Inspection: setup not costed — no calculator setup time, no real per-machine setup_time_hr for Default in HR Rates.',
          'Chip loss 73% — over 65% of the billet is machined away.',
          'Material priced on rectangular bar stock for India: 4.995 USD/kg.',
          'Machine axis requirement not derived: the CAD analysis carries no feature tool axes, so no mill class is excluded.',
        ],
      }),
    ).toEqual([]);
  });

  it('an operation that cannot be costed is a gap, with the reason Apply records it under', () => {
    expect(
      costGapsOf({
        ...priced,
        processLines: [line(), line({ process: 'Broaching', cycleTimeMin: 0 })],
      }),
    ).toEqual([
      'Broaching not costed: no cycle time was resolved for this operation, so it cannot be costed or persisted.',
    ]);
    expect(
      costGapsOf({
        ...priced,
        processLines: [
          line({
            process: 'Honing',
            physicsGap: {
              gapType: 'unsupported_operation',
              process: 'Honing',
              machineClass: 'hone',
              reason: 'no honing calculator',
            },
          }),
        ],
      }),
    ).toEqual(['Honing not costed: no honing calculator.']);
  });

  it('a No Cost Feature line is a gap, named by its reason', () => {
    expect(
      costGapsOf({
        ...priced,
        processLines: [
          line(),
          noCostFeatureLine({
            reason: 'Knurling has no machine in this factory',
            processGroup: 'Machining',
          }),
        ],
      }),
    ).toEqual(['Not costed: Knurling has no machine in this factory.']);
  });

  it('an operation the route leaves out entirely is a gap; one already named by its line is not repeated', () => {
    expect(
      costGapsOf({
        ...priced,
        processLines: [line({ process: 'Broaching', cycleTimeMin: 0 })],
        uncostedOperations: ['Broaching', 'Heat Treatment'],
      }),
    ).toEqual([
      'Broaching not costed: no cycle time was resolved for this operation, so it cannot be costed or persisted.',
      'Heat Treatment not costed.',
    ]);
  });

  it('says why an operation the route leaves out is not costed, where the engine gives the reason', () => {
    expect(
      costGapsOf({
        ...priced,
        processLines: [],
        uncostedOperations: [
          'Material Drying',
          'Side Action (Slide/Lifter)',
          'Heat Treatment',
        ],
        uncostedReasons: {
          'Material Drying': 'missing a dryer price for the 48 kg/h class',
          'Side Action (Slide/Lifter)':
            'the reference has the slide speed, not yet read by the model',
        },
      }),
    ).toEqual([
      'Material Drying not costed: missing a dryer price for the 48 kg/h class.',
      'Side Action (Slide/Lifter) not costed: the reference has the slide speed, not yet read by the model.',
      'Heat Treatment not costed.',
    ]);
  });

  it("a material with no price on file is a gap; a priced one, or an assembly's parts' material, is not", () => {
    expect(
      costGapsOf({
        materialGrade: 'SS416',
        materialCost: 0,
        materialSource: 'default',
        processLines: [line()],
      }),
    ).toEqual(['Material not costed: "SS416" has no price on file.']);
    expect(
      costGapsOf({
        materialGrade: 'Unknown',
        materialCost: 0,
        materialSource: 'default',
      }),
    ).toEqual(['Material not costed: the part has no material grade.']);
    expect(
      costGapsOf({
        materialGrade: '',
        materialCost: 0,
        materialSource: 'db',
        processLines: [line()],
      }),
    ).toEqual([]);
  });

  it('a quote that cannot be priced says what it needs, once', () => {
    expect(
      costGapsOf({
        scenarioReady: false,
        missingInputs: ['materialGrade'],
        materialCost: 0,
        materialSource: 'default',
      }),
    ).toEqual([
      'Not priced: the part has no material grade (choose one in Material Grade, then Apply).',
    ]);
  });
});

describe('what a part costed from its drawing leaves out for want of a depth', () => {
  const bore = { feature: 'A bore (Main bore Ø500)', upToMm3: 78_539_816.3 };

  it('names the one feature, and how much it could take out', () => {
    expect(unmeasuredFeaturesGap({ unmeasured: [bore] })).toBe(
      "Not in the cost: the bore (Main bore Ø500), which the drawing's reading gives no depth for (up to 78,540 cm³).",
    );
  });

  it('counts several and names the largest', () => {
    expect(
      unmeasuredFeaturesGap({
        unmeasured: [
          { feature: '2 steps (corner recess)', upToMm3: 5_000 },
          bore,
          { feature: 'A other (lay pattern)', upToMm3: null },
        ],
      }),
    ).toBe(
      "Not in the cost: 3 features the drawing's reading does not fully size; the largest of the 2 that can be bounded is the bore (Main bore Ø500) (up to 78,540 cm³).",
    );
    expect(
      unmeasuredFeaturesGap({
        unmeasured: [{ feature: '2 steps (corner recess)', upToMm3: 5_000 }, bore],
      }),
    ).toBe(
      "Not in the cost: 2 features the drawing's reading gives no depth for; the largest is the bore (Main bore Ø500) (up to 78,540 cm³).",
    );
  });

  it("counts a feature that cannot be bounded: the line and the measurement's own list give the same number", () => {
    expect(
      unmeasuredFeaturesGap({
        unmeasured: [{ feature: 'A other (lay pattern)', upToMm3: null }],
      }),
    ).toBe(
      "Not in the cost: the other (lay pattern), which the drawing's reading does not size.",
    );
    expect(
      unmeasuredFeaturesGap({
        unmeasured: [
          { feature: 'A other (lay pattern)', upToMm3: null },
          { feature: 'A pocket (relief)', upToMm3: null },
        ],
      }),
    ).toBe("Not in the cost: 2 features the drawing's reading does not size.");
  });

  it('is nothing when no feature was left out, and for a part that is not measured from a drawing', () => {
    expect(unmeasuredFeaturesGap({ unmeasured: [] })).toBeNull();
    expect(unmeasuredFeaturesGap({})).toBeNull();
    expect(unmeasuredFeaturesGap(undefined)).toBeNull();
  });
});
