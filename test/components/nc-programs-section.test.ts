import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { NcProgramsSection } from '@/components/features/manufacturing-intelligence/NcProgramsSection';
import type { CamSetupPlan, NcProgram, NcSetup } from '@/lib/cam/nc-programs';

const PROGRAM: NcProgram = {
  id: 'p1',
  fileName: 'part.nc',
  kind: 'mill',
  totalSeconds: 62.962,
  createdAt: '2026-12-04T06:00:00Z',
  machine: {
    name: 'Test Mill',
    machineClass: '3_axis_mill',
    location: 'India',
    sources: {
      rapidMmMin: {
        value: 40000,
        source: 'Machine record: Test Mill (rapid_traverse_mm_per_min)',
        assumed: false,
      },
      accelMmS2: { value: 2000, source: 'Assumption: about 0.2 g', assumed: true },
      junctionDeviationMm: { value: 0.01, source: 'Assumption: 0.01 mm', assumed: true },
    },
  },
  result: {
    version: 'nc-time-1',
    complete: true,
    units: 'mm',
    totalS: 62.962,
    cuttingS: 47.217,
    rapidS: 10.346,
    toolChangeS: 5.4,
    dwellS: 0,
    spindleS: 0,
    nominalS: 54.434,
    cuttingMm: 900,
    rapidMm: 400,
    counts: { blocks: 30, moves: 40, arcs: 0, toolChanges: 3, holes: 6 },
    operations: [
      {
        index: 0,
        tool: '1',
        label: 'FACE MILL',
        firstLine: 3,
        lastLine: 12,
        totalS: 23.592,
        cuttingS: 20,
        rapidS: 2,
        toolChangeS: 1.8,
        dwellS: 0,
        cuttingMm: 700,
        feedMmMin: 2241,
        rpm: 2801,
      },
      {
        index: 1,
        tool: '2',
        label: 'DRILL 6.8 MM',
        firstLine: 13,
        lastLine: 20,
        totalS: 23.253,
        cuttingS: 18,
        rapidS: 4,
        toolChangeS: 1.8,
        dwellS: 0,
        cuttingMm: 150,
      },
      {
        index: 2,
        tool: '3',
        label: 'TAP M8',
        firstLine: 21,
        lastLine: 28,
        totalS: 16.117,
        cuttingS: 9,
        rapidS: 4,
        toolChangeS: 1.8,
        dwellS: 0,
        cuttingMm: 50,
      },
    ],
    assumptions: [],
    warnings: [],
  },
};

vi.mock('@/components/ui/collapsible', () => ({
  Collapsible: ({ children }: { children: unknown }) => children,
  CollapsibleTrigger: ({ children }: { children: unknown }) =>
    createElement('button', null, children as string),
  CollapsibleContent: ({ children }: { children: unknown }) => children,
}));

const state = vi.hoisted((): { programs: unknown; setups: unknown } => ({
  programs: [],
  setups: [],
}));
vi.mock('@/lib/api/hooks/useNcPrograms', () => ({
  useNcPrograms: () => ({ data: state.programs, isLoading: false, error: null }),
  useAddNcProgram: () => ({ isPending: false, mutate: vi.fn() }),
  useGenerateNcPrograms: () => ({ isPending: false, mutate: vi.fn() }),
  useRemoveNcProgram: () => ({ isPending: false, mutate: vi.fn(), variables: undefined }),
  useNcToolpath: () => ({ data: undefined, isLoading: false, error: null }),
  useNcToolpaths: () => ({
    data: undefined,
    isLoading: false,
    error: null,
    isFetching: false,
    refetch: vi.fn(),
  }),
  useNcSetups: () => ({
    data: {
      machine: { id: 'm1', name: 'Test 5 Axis Mill', machineClass: '5_axis_mill' },
      setups: state.setups,
    },
    isLoading: false,
    error: null,
  }),
  useNcSetupToolpaths: () => ({
    data: undefined,
    isLoading: false,
    error: null,
    isFetching: false,
    refetch: vi.fn(),
  }),
  fetchSetupProgram: vi.fn(),
}));

const text = (markup: string) => markup.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
const html = (
  programs: NcProgram[],
  fromDrawing = false,
  partSetupS: number | null = null,
  setupPlan: CamSetupPlan | null = null,
  setups: NcSetup[] = [],
) => {
  state.programs = programs;
  state.setups = setups;
  return text(
    renderToStaticMarkup(
      createElement(NcProgramsSection, {
        itemId: 'item',
        fromDrawing,
        partSetupS,
        setupPlan,
      }),
    ),
  );
};

describe('the NC Programs section of the part page', () => {
  it("shows each program's machine time and the CAM-style time beside it, and no time of the old calculators", () => {
    const out = html([PROGRAM]);
    expect(out).toContain('|part.nc|Test Mill|');
    expect(out).toContain('|Machine time (CAM)|1 min 03 s|');
    expect(out).toContain('|Length / feed (CAM screen)|54.4 s (+16% on the machine)|');
    expect(out).not.toContain('Calculators');
    expect(out).toContain('2 machine values are assumptions');
    expect(out).toContain('3 operations');
  });

  it('shows the way to the tool change beside the other figures once a program is timed with it, and not before', () => {
    expect(html([PROGRAM])).not.toContain('to tool change');
    const timed: NcProgram = {
      ...PROGRAM,
      result: {
        ...PROGRAM.result,
        version: 'nc-time-6',
        retractS: 4.4,
        operations: PROGRAM.result.operations.map((o) => ({ ...o, retractS: 1.467 })),
      },
    };
    const out = html([timed]);
    expect(out).toContain(
      '|Cutting · rapid · to tool change · tool change|47.2 s · 10.3 s · 4.4 s · 5.4 s|',
    );
    expect(out).toContain('To tool change');
  });

  it('lists every machine value with what it rests on, the assumed ones marked', () => {
    const out = html([PROGRAM]);
    expect(out).toContain('|Value|Figure|Rests on|');
    expect(out).toContain(
      '|Rapid rate|Machine record: Test Mill (rapid_traverse_mm_per_min)|40,000 mm/min|Machine data|',
    );
    expect(out).toContain(
      '|Acceleration|Assumption: about 0.2 g|2,000 mm/s²|Assumption|',
    );
  });

  it("lists each operation at the feed and speed its program runs it at, and the tool sheet's as the tool's base data", () => {
    const out = html([PROGRAM]);
    expect(out).toContain('|DOC mm|Stepover mm|');
    expect(out).toContain('|FACE MILL|T1|2,241|2,801|Not set|Not set|700 mm|');
    expect(out).toContain('|DRILL 6.8 MM|T2|Not set|Not set|');
  });

  it('shows the depth of cut measured from each program, beside the planned stepover', () => {
    const out = html([
      {
        ...PROGRAM,
        result: {
          ...PROGRAM.result,
          operations: PROGRAM.result.operations.map((o) => ({
            ...o,
            depthMm: 2.5,
            levels: 4,
          })),
        },
      },
    ]);
    expect(out).toContain('|FACE MILL|T1|2,241|2,801|2.5|Not set|700 mm|');
  });

  it("keeps the tool sheet's own data as the base", () => {
    const out = html([PROGRAM]);
    expect(out).toContain('|Base rpm|Base feed mm/min|');
  });

  it("offers the upload when there is no program, and explains itself only then or for a drawing's estimate", () => {
    expect(html([])).toContain('Upload NC program');
    expect(html([])).toContain('That time sets its machining cost.');
    expect(html([], true)).toContain('an estimate whose feature positions are assumed');
  });

  it('warns when the program has something it could not read', () => {
    const incomplete = {
      ...PROGRAM,
      result: {
        ...PROGRAM.result,
        complete: false,
        warnings: [
          {
            code: 'subprogram',
            count: 2,
            firstLine: 40,
            text: 'a subprogram call (M98 / G65): its motion is not in this file',
          },
        ],
      },
    };
    expect(html([incomplete])).toContain(
      'Incomplete: a subprogram call (M98 / G65): its motion is not in this file (2×, from line 40).',
    );
  });
});

describe('programs generated from the 3D model', () => {
  const generated = (i: number, totalS: number): NcProgram => ({
    ...PROGRAM,
    id: `g${i.toString()}`,
    fileName: `model-setup-${i.toString()}-top.nc`,
    totalSeconds: totalS,
    result: {
      ...PROGRAM.result,
      totalS,
      generated: {
        version: 'cam-gen-1',
        setup: i === 1 ? 'SETUP 1 - TOP' : 'SETUP 2 - BOTTOM, FLIPPED',
        frame: i === 1 ? 'top' : 'bottom',
        setupIndex: i,
        setups: 2,
        materialGroup: 'cast_iron',
        tools: [
          {
            number: 1,
            kind: 'face',
            diameterMm: 50,
            teeth: 4,
            label: 'FACE MILL D50',
            rpm: 1600,
            feedMmMin: 900,
          },
        ],
        stockMm: [104, 84, 33],
        unreachedPct: 6.5,
        holes: { drilled: 4, found: 4 },
        assumptions: ['cutting data for cast_iron: general carbide starting values'],
        warnings: ['threads are not modelled as such in a 3D model'],
      },
    },
  });

  it('lists each cutting figure with what it rests on, once the programs are planned inside the reference ranges', () => {
    const before = html([generated(1, 60)]);
    expect(before).toContain('starting values');
    expect(before).not.toContain('|Cutting figure|Figure|Rests on|');
    const one = generated(1, 60);
    const made = one.result.generated;
    if (!made) throw new Error('the fixture is a generated program');
    const planned: NcProgram = {
      ...one,
      result: {
        ...one.result,
        generated: {
          ...made,
          version: 'cam-gen-23',
          cuttingSources: [
            {
              value: 'Top spindle speed',
              figure: '10,000 rpm',
              basis: 'machine_data',
              source: 'Machine record: Test Mill (spindle_speed_rpm)',
            },
            {
              value: 'End mill cutting speed',
              figure: '152 m/min',
              basis: 'manufacturer',
              check: true,
              source: "tool makers' tables; the reference's range is 60 to 120 m/min",
            },
            {
              value: 'Tap cutting speed',
              figure: '12 m/min',
              basis: 'manufacturer',
              source: "tool makers' published tables for steel",
            },
            {
              value: 'Spindle torque',
              figure: 'not checked',
              basis: 'assumption',
              source: 'No machine record states its spindle torque',
            },
          ],
        },
      },
    };
    const out = html([planned]);
    expect(out).toContain('published values, held to this machine and to each feature');
    expect(out).toContain('|Cutting figure|Figure|Rests on|');
    expect(out).toContain(
      '|Top spindle speed|Machine record: Test Mill (spindle_speed_rpm)|10,000 rpm|Machine data|',
    );
    expect(out).toContain('|152 m/min|Maker&#x27;s figure, above the reference range|');
    expect(out).toContain('|12 m/min|Maker&#x27;s figure|');
    expect(out).toContain('|not checked|Assumption|');
    expect(out).toContain('cutting data for cast_iron: general carbide starting values');
  });

  it('offers the generation, adds up the generated setups and says what they do not reach', () => {
    const out = html([generated(1, 600), generated(2, 120), PROGRAM]);
    expect(out).toContain('Generate again from 3D model');
    expect(out).not.toContain('That time sets its machining cost.');
    expect(out).toContain(
      '|All 2 work planes together|Generated from the 3D model: 2 programs, one for each side the part is cut from (a work plane), on Test Mill|; about 6.5% of the material to remove is not reached by these 3-axis setups',
    );
    expect(out).not.toContain('setups together');
    expect(out).toContain('|Play all on model|');
    expect(out).toContain('|Machine time (CAM), all setups|12 min 00 s|');
    expect(out).toContain(
      '|Length / feed (CAM screen)|1 min 49 s (+561% on the machine)|',
    );
    expect(out).toContain('|Cutting · rapid · tool change|1 min 34 s · 20.7 s · 10.8 s|');
    expect(out).toContain('|Work planes · operations · tools|2 · 6 · 1|');
    expect(out).toContain('|1|TOP|3|900 mm|47.2 s|10.3 s|5.4 s|10 min 00 s|');
    expect(out).toContain(
      '|All work planes|6|1.8 m|1 min 34 s|20.7 s|10.8 s|12 min 00 s|',
    );
    expect(out).toContain('6 operations and 1 tools over all work planes');
    expect(out).toContain(
      '|Work plane 1 of 2 · TOP|From the 3D model, program 1 of 2 · Test Mill|',
    );
    expect(out).toContain('threads are not modelled as such in a 3D model');
    expect(out).toContain('Cut as cast iron with 1 tools');
    expect(out).toContain('|part.nc|Test Mill|');
  });

  it("adds the costed part setup (load, clamp each setup, turn over, unload) to the machine time for the part's time on the machine", () => {
    const out = html([generated(1, 600), generated(2, 120)], false, 154);
    expect(out).toContain(
      '|Machine time (CAM), all setups|12 min 00 s|Part setup: load, clamp each setup, turn over, unload|2 min 34 s|On the machine for one part|14 min 34 s|',
    );
    expect(out).toContain('Part setup is the route&#x27;s Part Setup line as costed');
    expect(out).not.toContain('not in these times');
  });

  it('says the clamping between setups is not in the time while the part has no costed Part Setup line', () => {
    const out = html([generated(1, 600), generated(2, 120)]);
    expect(out).not.toContain('On the machine for one part');
    expect(out).toContain('the part has no costed Part Setup line yet');
  });

  const setup = (
    number: number,
    sides: string[],
    totalS: number,
    indexS: number,
  ): NcSetup => ({
    ...generated(number, totalS),
    id: `setup-${number.toString()}`,
    fileName: `setup-${number.toString()}-of-2.nc`,
    number,
    of: 2,
    sides: sides.map((name, at) => ({
      programId: `g${at.toString()}`,
      fileName: `model-setup-${at.toString()}-top.nc`,
      name,
    })),
    result: {
      ...generated(number, totalS).result,
      indexS,
      counts: { ...PROGRAM.result.counts, tableTurns: sides.length - 1 },
      operations: PROGRAM.result.operations.map((o, at) => ({
        ...o,
        indexS: at === 1 ? indexS : 0,
        side: sides[at % sides.length] ?? '',
      })),
    },
  });
  const plan: CamSetupPlan = {
    from: 'cam',
    assumed: null,
    maxTiltDeg: 120,
    basis:
      '3 sides to cut on a 5 axis mill that tilts its tool 120 degrees from the table: 2 are reached in one clamping and 1 after the part is turned over',
    setups: [
      {
        sides: 2,
        oblique: false,
        programs: ['model-setup-1-top.nc', 'model-setup-3-top.nc'],
      },
      { sides: 1, oblique: false, programs: ['model-setup-2-top.nc'] },
    ],
  };
  const SETUPS = [
    setup(1, ['TOP', 'SIDE +X'], 660, 1.1),
    setup(2, ['BOTTOM, FLIPPED'], 120, 0),
  ];

  it("lists the machine's setups, each one program with its operations inside: no row and no card for a side", () => {
    const out = html(
      [generated(1, 600), generated(2, 120), generated(3, 60), PROGRAM],
      false,
      null,
      plan,
      SETUPS,
    );
    expect(out).toContain('|All |2 setups| together|Test 5 Axis Mill|');
    expect(out).toContain('|Setups · operations · tools|2 · 6 · 1|');
    expect(out).toContain(
      '|Cutting · rapid · tool change · table turn|1 min 34 s · 20.7 s · 10.8 s · 1.1 s|',
    );
    expect(out).toContain('|Cut length · tool changes · table turns|1.8 m · 6 · 1|');
    expect(out).toContain(
      '|1|Setup 1 · 2 sides|3|900 mm|47.2 s|10.3 s|5.4 s|1.1 s|11 min 00 s|',
    );
    expect(out).toContain(
      '|2|Setup 2 · 1 side|3|900 mm|47.2 s|10.3 s|5.4 s|0 s|2 min 00 s|',
    );
    expect(out).toContain('|Setup 1 of 2 · 2 sides|Play setup on model|');
    expect(out).toContain('|Machine time (CAM), this setup|11 min 00 s|');
    expect(out).toContain('|Sides · operations · tools|2 · 3 · 3|');
    expect(out).toContain('3 operations and 3 tools in this setup');
    expect(out).toContain('|Setup 2 of 2 · 1 side|Play setup on model|');
    expect(out).toContain('|Setup 1 of 2|');
    expect(out).not.toContain('work plane');
    expect(out).not.toContain('Work plane');
    expect(out).not.toContain('One clamping of the part');
    expect(out).not.toContain('SETUP 1 - TOP');
    expect(out).not.toContain(plan.basis);
    expect(out).not.toContain('Part setup is the route');
    expect(out).not.toContain('From the 3D model, program');
    expect(out).not.toContain('Cut as cast iron');
    expect(out.split('threads are not modelled as such in a 3D model')).toHaveLength(2);
    expect(out).toContain('|part.nc|Test Mill|');
  });

  it("keeps the reason for that many setups as the title's hint, with what was assumed of the machine", () => {
    state.programs = [generated(1, 600), generated(2, 120), generated(3, 60)];
    state.setups = SETUPS;
    const markup = renderToStaticMarkup(
      createElement(NcProgramsSection, {
        itemId: 'item',
        setupPlan: { ...plan, assumed: 'the machine record states no tilt limit' },
      }),
    );
    expect(markup).toContain(
      `title="${plan.basis}. Assumed: the machine record states no tilt limit"`,
    );
    expect(markup).toContain('aria-label="Download the NC program of setup 2"');
    expect(markup).toContain(
      'title="Cut on SIDE +X. Show this operation on the 3D model"',
    );
  });

  it('a single setup has its own card and no card of all setups', () => {
    const only: NcSetup = {
      ...setup(1, ['TOP', 'BOTTOM, FLIPPED', 'SIDE +X'], 700, 2.2),
      of: 1,
    };
    const out = html(
      [generated(1, 600), generated(2, 120), generated(3, 60)],
      false,
      154,
      { ...plan, setups: [{ sides: 3, oblique: false, programs: [] }] },
      [only],
    );
    expect(out).not.toContain('together');
    expect(out).toContain('|Setup 1 of 1 · 3 sides|Play setup on model|');
    expect(out).toContain('|Machine time (CAM), this setup|11 min 40 s|');
    expect(out).not.toContain('Generated from the 3D model: ');
    expect(out.split('threads are not modelled as such in a 3D model')).toHaveLength(2);
  });

  it("adds the costed part setup to the setups' machine time, with no note beside it", () => {
    const out = html(
      [generated(1, 600), generated(2, 120), generated(3, 60)],
      false,
      154,
      plan,
      SETUPS,
    );
    expect(out).toContain(
      '|Machine time (CAM), all setups|13 min 00 s|Part setup: load, clamp each setup, turn over, unload|2 min 34 s|On the machine for one part|15 min 34 s|',
    );
    expect(out).not.toContain('Part Setup line as costed');
  });

  it("without the machine's setups the programs are listed as they are, whatever the cost's plan says", () => {
    const out = html([generated(1, 600), generated(2, 120)], false, null, plan);
    expect(out).toContain('|All 2 work planes together|');
    expect(out).not.toContain('Setup 1 of');
  });

  it('keeps the one-line total for a single setup: there is nothing to add up', () => {
    const out = html([generated(1, 600)]);
    expect(out).not.toContain('setups together');
    expect(out).toContain(
      'Generated from the 3D model: |1 program, |10 min 00 s| on the machine',
    );
  });

  it('offers a first generation when none is kept', () => {
    expect(html([PROGRAM])).toContain('|Generate from 3D model|');
  });
});

describe('a part with only its 2D drawing', () => {
  const planned: NcProgram = {
    ...PROGRAM,
    id: 'd1',
    fileName: 'drawing-setup-1-top.nc',
    result: {
      ...PROGRAM.result,
      generated: {
        version: 'cam-gen-1',
        setup: 'SETUP 1 - TOP',
        frame: 'top',
        setupIndex: 1,
        setups: 1,
        source: 'drawing',
        materialGroup: 'aluminum',
        tools: [
          {
            number: 1,
            kind: 'face',
            diameterMm: 50,
            teeth: 4,
            label: 'FACE MILL D50',
            rpm: 1600,
            feedMmMin: 900,
          },
        ],
        stockMm: [104, 84, 33],
        unreachedPct: 0,
        holes: { drilled: 4, found: 4 },
        assumptions: [],
        warnings: [],
      },
    },
  };

  it('has no button to generate again once its toolpaths are planned: the estimate and the upload stay', () => {
    const out = html([planned], true);
    expect(out).not.toContain('Generate again');
    expect(out).not.toContain('Generate from 2D drawing');
    expect(out).toContain(
      'Estimated from the 2D drawing: |1 program, |1 min 03 s| on the machine',
    );
    expect(out).toContain('Upload NC program');
  });

  it('offers the planning while none is kept, which is also the way to retry one that failed', () => {
    expect(html([], true)).toContain('|Generate from 2D drawing|');
    expect(html([PROGRAM], true)).toContain('|Generate from 2D drawing|');
  });
});
