import {
  MAX_DFM_ISSUES,
  dfmEngineOf,
  dfmOfChecks,
  dfmOfRules,
} from '../../../modules/cost-studio/part-dfm';

const GRAPH = {
  feature_graph_v2: {
    metadata: {
      face_map: Array.from({ length: 10 }, (_, face_id) => ({
        face_id,
        tri_start: face_id,
        tri_count: 1,
      })),
    },
    features: [
      {
        id: 'hole',
        feature_type: 'SimpleHole',
        occurrences: [{ face_ids: [1] }, { face_ids: [2, 10] }, { face_ids: [3] }],
      },
      {
        id: 'pocket',
        feature_type: 'PocketV2',
        occurrences: [{ face_ids: [4, 5] }, { face_ids: [6] }],
      },
    ],
  },
};
const finding = (over: Record<string, unknown>) => ({
  rule: 'DeepHole',
  severity: 'major',
  label: '2 of 3 holes: depth over diameter 7.5',
  limit: 'at most 5',
  source: 'tblOperationSizeRanges',
  recommendation: 'Shorten the hole or widen it.',
  featureIds: ['hole'],
  occurrences: [],
  faces: [],
  ...over,
});
const check = (name: string, status: string, detail = '') => ({
  rule: name,
  name,
  limit: '',
  source: '',
  status,
  detail,
});

describe('the engine that judges a part', () => {
  it("is the one of the part's own process, and the machining one for any other part", () => {
    expect(
      [
        'forged',
        'plastic_molded',
        'sand_cast',
        'machined',
        'sheet_metal',
        null,
        undefined,
      ].map(dfmEngineOf),
    ).toEqual([
      'forging',
      'plastic molding',
      'sand casting',
      'machining',
      'machining',
      'machining',
      'machining',
    ]);
  });
});

describe('the findings of the machining and the forging checks', () => {
  it("are read the most severe first, each with an id, the engine's words and the faces of every place it names", () => {
    const dfm = dfmOfChecks(
      'machining',
      {
        status: 'ok',
        reasons: [],
        result: {
          findings: [
            finding({
              occurrences: [
                { featureId: 'hole', occurrenceIndex: 0 },
                { featureId: 'hole', occurrenceIndex: 1 },
              ],
            }),
            finding({
              rule: 'SharpCorner',
              severity: 'critical',
              label: '2 pockets: inside corner 0.5 mm',
              limit: 'at least 1 mm',
              recommendation: '',
              featureIds: ['pocket'],
              occurrences: [
                { featureId: 'pocket', occurrenceIndex: 1 },
                { featureId: 'pocket', occurrenceIndex: 0 },
              ],
            }),
            finding({
              rule: 'PartSize',
              severity: 'minor',
              label: 'The part is long for its section.',
              limit: '',
              featureIds: [],
            }),
          ],
          checks: [
            check('Hole depth', 'failed'),
            check('Drill size', 'passed'),
            check('Corner radius', 'failed'),
            check('Wall', 'not_evaluated', 'The analysis measures no walls.'),
            check('Tool reach', 'passed'),
          ],
        },
      },
      GRAPH,
    );
    expect(dfm).toEqual({
      engine: 'machining',
      judged: true,
      passed: 2,
      notJudged: [{ check: 'Wall', why: 'The analysis measures no walls.' }],
      notes: [],
      outcomes: [
        { rule: 'Hole depth', name: 'Hole depth', status: 'failed', detail: '' },
        { rule: 'Drill size', name: 'Drill size', status: 'passed', detail: '' },
        { rule: 'Corner radius', name: 'Corner radius', status: 'failed', detail: '' },
        {
          rule: 'Wall',
          name: 'Wall',
          status: 'not_evaluated',
          detail: 'The analysis measures no walls.',
        },
        { rule: 'Tool reach', name: 'Tool reach', status: 'passed', detail: '' },
      ],
      issues: [
        {
          id: 'd1',
          rule: 'SharpCorner',
          severity: 'critical',
          issue: '2 pockets: inside corner 0.5 mm',
          limit: 'at least 1 mm',
          advice: '',
          places: [[6], [4, 5]],
        },
        {
          id: 'd2',
          rule: 'DeepHole',
          severity: 'major',
          issue: '2 of 3 holes: depth over diameter 7.5',
          limit: 'at most 5',
          advice: 'Shorten the hole or widen it.',
          places: [[1], [2]],
        },
        {
          id: 'd3',
          rule: 'PartSize',
          severity: 'minor',
          issue: 'The part is long for its section.',
          limit: '',
          advice: 'Shorten the hole or widen it.',
          places: [],
        },
      ],
    });
  });

  it('give a finding about faces no feature holds one place of those faces, and none when the model draws none of them', () => {
    const dfm = dfmOfChecks(
      'forging',
      {
        status: 'ok',
        reasons: [],
        result: {
          checks: [],
          findings: [
            finding({
              rule: 'Draft',
              label: '3 walls with too little draft',
              occurrences: [],
              faces: [7, 8, 10],
            }),
            finding({
              rule: 'Rib',
              label: 'A rib the analysis no longer has',
              occurrences: [{ featureId: 'gone', occurrenceIndex: 0 }],
              faces: [10],
            }),
          ],
        },
      },
      GRAPH,
    );
    expect(dfm.issues.map((issue) => [issue.id, issue.places])).toEqual([
      ['d1', [[7, 8]]],
      ['d2', []],
    ]);
  });

  it('say why when the engine could not judge the part, and give no finding', () => {
    expect(
      dfmOfChecks(
        'forging',
        {
          status: 'no_analysis',
          result: null,
          reasons: [
            'The part has no forging analysis: set its Process to Forging and it is analysed as a forging by itself.',
          ],
        },
        GRAPH,
      ),
    ).toEqual({
      engine: 'forging',
      judged: false,
      issues: [],
      passed: 0,
      notJudged: [],
      notes: [
        'The part has no forging analysis: set its Process to Forging and it is analysed as a forging by itself.',
      ],
      outcomes: [],
    });
  });

  it('list at most a page of findings and say how many are not listed', () => {
    const many = Array.from({ length: MAX_DFM_ISSUES + 3 }, (_, index) =>
      finding({
        rule: `Rule${index}`,
        severity: index === MAX_DFM_ISSUES + 2 ? 'critical' : 'minor',
      }),
    );
    const dfm = dfmOfChecks(
      'machining',
      { status: 'ok', reasons: [], result: { findings: many, checks: [] } },
      GRAPH,
    );
    expect(dfm.issues).toHaveLength(MAX_DFM_ISSUES);
    expect(dfm.issues[0]).toMatchObject({
      id: 'd1',
      rule: `Rule${MAX_DFM_ISSUES + 2}`,
      severity: 'critical',
    });
    expect(dfm.notes).toEqual(['3 more findings of lower severity are not listed.']);
  });
});

describe('the findings of the rule data', () => {
  const rule = (over: Record<string, unknown>) => ({
    rule: 'NoDraft',
    title: 'Draft angle',
    severity: 'Critical',
    measured: 0.25,
    threshold: 0.5,
    comparison: '<' as const,
    unit: 'deg',
    note: 'A face along the pull needs draft to release.',
    faces: [0, 1, 10],
    ...over,
  });

  it("are a molded part's with their faces as one place, in the engine's own wording", () => {
    const dfm = dfmOfRules(
      'plastic molding',
      {
        status: 'ok',
        reasons: ['"Nylon" has no single material type in Raw Materials.'],
        result: {
          findings: [
            rule({
              severity: 'Minor',
              rule: 'ThickSection',
              title: 'Thick section',
              measured: 4.2,
              threshold: 4,
              comparison: '>',
              unit: 'mm',
              note: null,
              faces: [9],
              label: 'Thick section: 4.2 mm (above minor limit 4)',
            }),
            rule({
              label: 'Draft angle: 2 faces, worst 0.25 deg (below critical limit 0.5)',
            }),
          ],
          passed: ['Ribs', 'Bosses'],
          notEvaluated: [{ rule: 'Sink', reason: 'The analysis measures no sink.' }],
          notes: ['Walls are measured to 0.1 mm.'],
        },
      },
      GRAPH,
      true,
    );
    expect(dfm).toEqual({
      engine: 'plastic molding',
      judged: true,
      passed: 2,
      notJudged: [{ check: 'Sink', why: 'The analysis measures no sink.' }],
      notes: [
        '"Nylon" has no single material type in Raw Materials.',
        'Walls are measured to 0.1 mm.',
      ],
      outcomes: [
        { rule: 'ThickSection', name: 'ThickSection', status: 'failed', detail: '' },
        { rule: 'NoDraft', name: 'NoDraft', status: 'failed', detail: '' },
        { rule: 'Ribs', name: 'Ribs', status: 'passed', detail: '' },
        { rule: 'Bosses', name: 'Bosses', status: 'passed', detail: '' },
        {
          rule: 'Sink',
          name: 'Sink',
          status: 'not_evaluated',
          detail: 'The analysis measures no sink.',
        },
      ],
      issues: [
        {
          id: 'd1',
          rule: 'NoDraft',
          severity: 'critical',
          issue: 'Draft angle: 2 faces, worst 0.25 deg (below critical limit 0.5)',
          limit: 'not below 0.5 deg',
          advice: 'A face along the pull needs draft to release.',
          places: [[0, 1]],
        },
        {
          id: 'd2',
          rule: 'ThickSection',
          severity: 'minor',
          issue: 'Thick section: 4.2 mm (above minor limit 4)',
          limit: 'not above 4 mm',
          advice: '',
          places: [[9]],
        },
      ],
    });
  });

  it("are a sand casting's in words only: its analysis numbers the faces its own way, so none is given as a place", () => {
    const dfm = dfmOfRules(
      'sand casting',
      {
        status: 'ok',
        reasons: [],
        result: {
          findings: [
            rule({
              rule: 'ThinWall',
              title: 'Wall thickness',
              severity: 'Major',
              measured: 2.5,
              threshold: 3,
              unit: 'mm',
            }),
          ],
          passed: [],
          notEvaluated: [],
        },
      },
      GRAPH,
      false,
    );
    expect(dfm.issues).toEqual([
      {
        id: 'd1',
        rule: 'ThinWall',
        severity: 'major',
        issue: 'Wall thickness: 2.5 mm (below the major limit 3)',
        limit: 'not below 3 mm',
        advice: 'A face along the pull needs draft to release.',
        places: [],
      },
    ]);
    expect(dfm.notes).toEqual([
      expect.stringContaining('cannot be lit up in the 3D model here'),
    ]);
  });

  it('say why when the rule data or the analysis is missing', () => {
    expect(
      dfmOfRules(
        'sand casting',
        {
          status: 'unavailable',
          result: null,
          reasons: ['The rule data is not staged.'],
        },
        GRAPH,
        false,
      ),
    ).toEqual({
      engine: 'sand casting',
      judged: false,
      issues: [],
      passed: 0,
      notJudged: [],
      notes: ['The rule data is not staged.'],
      outcomes: [],
    });
  });
});
