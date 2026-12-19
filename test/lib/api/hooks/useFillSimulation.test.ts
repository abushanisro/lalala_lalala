import { describe, expect, it } from 'vitest';

import { fillSimulationInputsKey } from '@/lib/api/hooks/useFillSimulation';

describe('fill simulation inputs key', () => {
  it("changes with the part's grade and process, so a new material is read again", () => {
    const before = fillSimulationInputsKey('item-1', { scenarioOverrides: {} });
    const graded = fillSimulationInputsKey('item-1', {
      materialGrade: 'Generic ABS',
      scenarioOverrides: {},
    });
    const insert = fillSimulationInputsKey('item-1', {
      materialGrade: 'Generic ABS',
      scenarioOverrides: { processGroup: 'Assembly Molding' },
    });
    expect(before).toEqual(['bom-items', 'item-1', 'fill-simulation-inputs', null, null]);
    expect(graded).not.toEqual(before);
    expect(insert).not.toEqual(graded);
    expect(fillSimulationInputsKey('item-1', { material: 'PA66' })[3]).toBe('PA66');
  });

  it("stays under the part's own key, so an Apply refreshes it", () => {
    expect(fillSimulationInputsKey('item-1', undefined).slice(0, 2)).toEqual([
      'bom-items',
      'item-1',
    ]);
  });
});
