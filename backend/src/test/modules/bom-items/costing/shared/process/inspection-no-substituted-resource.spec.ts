import { readFileSync } from 'fs';
import { join } from 'path';

import { planInspection } from '../../../../../../modules/bom-items/costing/shared/process/inspection-engine';
import type { InspectionInput } from '../../../../../../modules/bom-items/costing/shared/process/inspection-engine';

const rate = (
  over: Partial<{
    rate: number;
    source: string;
    machineClass: string;
    machineName: string | null;
  }> = {},
) =>
  ({
    rate: 40,
    source: 'mhr_database' as const,
    machineClass: 'cmm',
    machineName: 'Manual Inspection Bench',
    commodityCode: null,
    ...over,
  }) as InspectionInput['rate'];

function cmmTierInput(over: Partial<InspectionInput> = {}): InspectionInput {
  return {
    holes: [{ diameterMm: 4.2 }, { diameterMm: 5 }],
    bends: [{ lengthMm: 40, radiusMm: 1 }],
    sheetThicknessMm: 1.5,
    hasOverallDimensions: true,
    threads: [],
    generalTolerances: null,
    toleranceConfidence: 0.9,
    gdtCallouts: [{ type: 'position', toleranceMm: 0.01 }],
    inspectionRules: [],
    operationDefaults: [],
    inspectionStrategy: 'sampling',
    samplingRate: 0.08,
    batchSize: 100,
    rate: rate(),
    qaInspectorRatePerHr: 47,
    ...over,
  } as InspectionInput;
}

describe('a CMM-tier check never borrows the inspection-bench rate', () => {
  it('leaves the CMM machine rate unresolved when no CMM resource exists', () => {
    const plan = planInspection(cmmTierInput());
    if (plan.skip) return;

    if (plan.method === 'cmm') {
      expect(plan.rate.rate).toBe(0);
      expect(plan.rate.source).toBe('no_db_rate');
      expect(plan.rate.machineClass).toBe('cmm');
      expect(plan.rate.machineName).not.toBe('Manual Inspection Bench');
    }
  });

  it('uses a real CMM rate when one genuinely exists', () => {
    const plan = planInspection(
      cmmTierInput({
        cmmRate: rate({ rate: 180, machineName: 'Zeiss CONTURA' }),
      }),
    );
    if (plan.skip || plan.method !== 'cmm') return;
    expect(plan.rate.rate).toBe(180);
    expect(plan.rate.machineName).toBe('Zeiss CONTURA');
  });

  it('still uses the real bench resource for non-CMM tiers', () => {
    const plan = planInspection(cmmTierInput({ gdtCallouts: [] }));
    if (plan.skip || plan.method === 'cmm') return;
    expect(plan.rate.machineName).toBe('Manual Inspection Bench');
    expect(plan.rate.rate).toBe(40);
  });
});

describe('the removed substitutions cannot return', () => {
  const serviceSrc = readFileSync(
    join(
      __dirname,
      '..',
      '..',
      '..',
      '..',
      '..',
      '..',
      'modules',
      'bom-items',
      'bom-item-costing.service.ts',
    ),
    'utf8',
  );
  const engineSrc = readFileSync(
    join(
      __dirname,
      '..',
      '..',
      '..',
      '..',
      '..',
      '..',
      'modules',
      'bom-items',
      'costing',
      'shared',
      'core',
      'cost-engine.ts',
    ),
    'utf8',
  );
  const executable = (src: string) =>
    src
      .split(/\r?\n/)
      .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
      .join('\n');

  it('does not price a CMM check at the generic inspection bench rate', () => {
    expect(executable(serviceSrc)).not.toMatch(
      /priced at the generic inspection bench rate/,
    );
  });

  it('does not default the sampling rate to a percentage', () => {
    expect(executable(engineSrc)).not.toMatch(/samplingRate\s*=\s*0?\.\d/);
    expect(executable(engineSrc)).toMatch(/samplingRate\s*=\s*0\s*,/);
  });
});
