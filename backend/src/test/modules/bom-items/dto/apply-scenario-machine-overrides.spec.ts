import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';

import {
  ApplyScenarioDto,
  MAX_MACHINE_OVERRIDES,
} from '../../../../modules/bom-items/dto/apply-scenario.dto';

const errorsFor = (count: number): string[] => {
  const body = {
    location: 'IN',
    batchSize: 1,
    annualVolume: 1,
    productionLifeYears: 1,
    route: { steps: [] },
    machineOverrides: Array.from({ length: count }, (_, i) => ({
      processKey: `p${i}`,
      mhrRecordId: null,
    })),
  };
  return validateSync(plainToInstance(ApplyScenarioDto, body))
    .filter((e) => e.property === 'machineOverrides')
    .map((e) => e.property);
};

describe('ApplyScenarioDto machineOverrides', () => {
  it('accepts as many machines as a route can have steps', () => {
    expect(errorsFor(MAX_MACHINE_OVERRIDES)).toEqual([]);
  });
  it('refuses more than that in one apply', () => {
    expect(errorsFor(MAX_MACHINE_OVERRIDES + 1)).toEqual(['machineOverrides']);
  });
});
