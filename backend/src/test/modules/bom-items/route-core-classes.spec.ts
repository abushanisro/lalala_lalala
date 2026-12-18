import { readFileSync } from 'fs';
import { join } from 'path';

import {
  getRouteCoreProcessClasses,
  getFormingProcessClasses,
  getEnginesForFamily,
} from '../../../modules/bom-items/costing/shared/core/manufacturing-process-registry';
import { MHR_RATE_MACHINE_CLASSES } from '../../../modules/bom-items/services/rate-resolution.service';

const SERVICE = join(
  __dirname,
  '..',
  '..',
  '..',
  'modules',
  'bom-items',
  'bom-item-costing.service.ts',
);
const source = readFileSync(SERVICE, 'utf8');

describe('the applied-generation read is not filtered by process class', () => {
  it('no longer filters the applied rows by machine class at all', () => {
    expect(source).not.toMatch(/\.in\('machine_class',\s*\[\s*'fiber_laser'/);
    expect(source).not.toContain(".in('machine_class', [...routeCoreProcessClasses])");

    expect(source).toContain('selectAppliedGeneration(');
  });

  it('covers every registered cutting and forming engine, plus press brake', () => {
    const core = getRouteCoreProcessClasses();
    for (const e of getEnginesForFamily('sheet_metal_cutting')) {
      expect(core.has(e.machineClass as string)).toBe(true);
    }
    for (const e of getEnginesForFamily('sheet_metal_forming')) {
      expect(core.has(e.machineClass as string)).toBe(true);
    }
    expect(core.has('press_brake')).toBe(true);
  });

  it('does not admit a secondary-op class as a route core process', () => {
    const core = getRouteCoreProcessClasses();
    for (const cls of [
      'tapping',
      'deburring',
      'pem_press',
      'drill_press',
      'hole_forming',
      'cmm',
    ]) {
      expect(core.has(cls)).toBe(false);
    }
  });

  it('reports only in-process benders as forming', () => {
    const forming = getFormingProcessClasses();
    expect(forming.has('press_brake')).toBe(false);
    expect(forming.has('standard_press')).toBe(true);
    expect(forming.has('fiber_laser')).toBe(false);
  });
});

describe('every registered route engine gets an MHR rate resolved', () => {
  const rated = new Set<string>(MHR_RATE_MACHINE_CLASSES as readonly string[]);

  it.each(
    [
      ...getEnginesForFamily('sheet_metal_cutting'),
      ...getEnginesForFamily('sheet_metal_forming'),
    ].map((e) => [e.machineClass as string] as const),
  )('resolves a rate for %s', (cls) => {
    expect(rated.has(cls)).toBe(true);
  });

  it('still fetches press brake, the shared secondary op', () => {
    expect(rated.has('press_brake')).toBe(true);
  });
});
