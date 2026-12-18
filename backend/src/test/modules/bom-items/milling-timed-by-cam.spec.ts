import { millingTimedByCam } from '../../../modules/bom-items/bom-item-costing.service';

describe("what times a machined part's cutting", () => {
  const machined = { scenarioOverrides: { processGroup: 'Stock Machining' } };

  it('its CAM programs, when it has a 3D model: no program, not costed', () => {
    expect(
      millingTimedByCam({ ...machined, file3dPath: 'p.stl', fileStepPath: 'p.step' }),
    ).toBe(true);
    expect(millingTimedByCam({ ...machined, file3dPath: 'p.stl' })).toBe(true);
    expect(millingTimedByCam({ ...machined, fileStepPath: 'p.step' })).toBe(true);
  });

  it('the calculators, when it has only a drawing: there is no model to program from', () => {
    expect(millingTimedByCam(machined)).toBe(false);
    expect(millingTimedByCam({ ...machined, file3dPath: null, fileStepPath: null })).toBe(
      false,
    );
  });

  it('the calculators for a process that is not machining from stock, with or without a model', () => {
    expect(
      millingTimedByCam({
        scenarioOverrides: { processGroup: 'Sand Casting' },
        file3dPath: 'p.stl',
      }),
    ).toBe(false);
    expect(
      millingTimedByCam({ scenarioOverrides: { processGroup: 'Sand Casting' } }),
    ).toBe(false);
  });

  it('a part with no process chosen yet is taken as machined from stock, so the model still decides', () => {
    expect(millingTimedByCam({ scenarioOverrides: null, file3dPath: 'p.stl' })).toBe(
      true,
    );
    expect(millingTimedByCam({ scenarioOverrides: null })).toBe(false);
  });
});
