import { readFileSync } from 'fs';
import { join } from 'path';

import {
  findRouteDataGaps,
  type RouteDataGapLine,
} from '../../../modules/bom-items/costing/shared/core/engine-kernel';

const CONTROLLER = join(
  __dirname,
  '..',
  '..',
  '..',
  'modules',
  'bom-items',
  'bom-items.controller.ts',
);

const executable = (src: string) =>
  src
    .split(/\r?\n/)
    .filter((l: string) => !/^\s*(\/\/|\*|\/\*)/.test(l))
    .join('\n');

describe('no fabricated manufacturing inputs can reach process_cost_records', () => {
  const source = readFileSync(CONTROLLER, 'utf8');

  const code = source
    .split(/\r?\n/)
    .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
    .join('\n');

  it.each([
    ['a material grade for a missing material', /\?\?\s*['"]IS2062 E250['"]/],
    ['a sheet thickness for a missing one', /sheetThicknessMm\s*\?\?\s*[1-9]/],
    ['a blank area for a missing one', /flatPatternAreaMm2\s*\?\?\s*[1-9]/],
    ['a tensile strength', /tensileStrengthMpa\s*:\s*\d/],
    ['a hole diameter', /diameterMm\s*:\s*\d+\s*[,}]/],
  ])('never substitutes %s', (_label, pattern) => {
    expect(code).not.toMatch(pattern);
  });

  it('has no auto-fill route that builds a routing from CAD gaps', () => {
    expect(code).not.toContain('auto-fill-processes');
    expect(code).not.toContain('auto_fill_from_cad');
  });
});

describe('the surviving write path refuses operations with missing costing data', () => {
  const line = (over: Partial<RouteDataGapLine> = {}): RouteDataGapLine => ({
    process: 'Laser Cutting',
    machineClass: 'fiber_laser',
    cycleTimeMin: 0.02,
    setupTimeMin: 30,
    ...over,
  });

  it('blocks a line whose cycle time could not be resolved', () => {
    const gaps = findRouteDataGaps([line({ process: 'Tandem Press', cycleTimeMin: 0 })]);
    expect(gaps).toHaveLength(1);
    expect(gaps[0]!.reason).toContain('no cycle time was resolved');
  });

  it('blocks a line carrying a structured physics gap', () => {
    const gaps = findRouteDataGaps([
      line({
        physicsGap: {
          gapType: 'missing_lookup',
          requiredAction: 'Seed sm_lookup_router_cut.',
        },
      }),
    ]);
    expect(gaps[0]!.reason).toBe('Seed sm_lookup_router_cut.');
  });

  it('allows a fully resolved operation through', () => {
    expect(findRouteDataGaps([line()])).toEqual([]);
  });
});

describe('an unresolved setup time is a data gap, not a substituted 15 minutes', () => {
  const line = (over: Partial<RouteDataGapLine> = {}): RouteDataGapLine => ({
    process: 'Standard Press',
    machineClass: 'standard_press',
    cycleTimeMin: 0.5,
    setupTimeMin: 30,
    ...over,
  });

  it('blocks a line whose setup time was never resolved', () => {
    const gaps = findRouteDataGaps([line({ setupTimeMin: undefined })]);
    expect(gaps).toHaveLength(1);
    expect(gaps[0]!.reason).toContain('will not persist a substituted one');
  });

  it('treats an explicit null the same as absent', () => {
    expect(findRouteDataGaps([line({ setupTimeMin: null })])).toHaveLength(1);
  });

  it('accepts a real zero — some operations genuinely have no setup', () => {
    expect(findRouteDataGaps([line({ process: 'Deburring', setupTimeMin: 0 })])).toEqual(
      [],
    );
  });

  it('accepts the real press setup the engine costs from', () => {
    expect(findRouteDataGaps([line({ setupTimeMin: 30 })])).toEqual([]);
  });

  it('has no substituted setup time left in the write path', () => {
    expect(executable(readFileSync(CONTROLLER, 'utf8'))).not.toMatch(
      /setupTimeMin\s*\?\?\s*\d/,
    );
  });
});
