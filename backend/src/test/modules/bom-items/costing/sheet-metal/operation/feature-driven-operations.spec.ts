import {
  composeFeatureDrivenOperations,
  composeOperationSequence,
  type FeatureDrivenOperationInput,
  type EMithranSharedContext,
} from '../../../../../../modules/bom-items/costing/sheet-metal/operation/feature-driven-operations';
import type { ProcessLineCost } from '../../../../../../modules/bom-items/dto/cost-breakdown.dto';

const rate = (machineClass: string) => ({
  rate: 20,
  source: 'mhr_database' as const,
  machineClass,
  machineName: 'test machine',
  commodityCode: null,
});

const CTX: EMithranSharedContext = {
  dlrPerHr: 36.3,
  qairPerHr: 46.67,
  inspTimeMin: 0.5,
  samplingRate: 0.08,
  yieldPct: 100,
  netMatCost: 0.04,
  netWeightKg: 0.024,
  scrapPricePerKg: 0,
};

function seccPart(
  over: Partial<FeatureDrivenOperationInput> = {},
): FeatureDrivenOperationInput {
  return {
    batchSize: 100_000,
    cutLengthMm: 290,
    threads: [],
    location: 'USA',
    holeCount: 4,
    tightestToleranceMm: null,
    extrudedFlangeCount: 0,
    counterboreCount: 0,
    countersinkCount: 0,
    pemCount: 2,
    pemCycleTimeSecFromCalculator: 8,
    pemCalculatorId: 'pem-calc',
    deburrCycleTimeSecFromCalculator: 19.62,
    deburrCalculatorId: 'deburr-calc',
    mhrRates: {
      deburring: rate('deburring'),
      tapping: rate('tapping'),
      holeForming: rate('hole_forming'),
      drillPress: rate('drill_press'),
      pemPress: rate('pem_press'),
    },
    ...over,
  } as FeatureDrivenOperationInput;
}

const names = (lines: readonly ProcessLineCost[]) => lines.map((l) => l.process);

describe('composeFeatureDrivenOperations — the reported SECC part', () => {
  it('includes PEM Insertion, because real hole data matched real PEM hardware', () => {
    const r = composeFeatureDrivenOperations(seccPart(), CTX);
    expect(names(r.postForm)).toContain('PEM Insertion');
  });

  it('includes Deburring, because the part has a real cut length', () => {
    expect(names(composeFeatureDrivenOperations(seccPart(), CTX).postForm)).toContain(
      'Deburring',
    );
  });

  it('omits every operation whose real feature gate is not satisfied', () => {
    const r = composeFeatureDrivenOperations(seccPart(), CTX);
    const all = [...names(r.preForm), ...names(r.postForm)];
    expect(all).not.toContain('Hole Extrusion (Burring)');
    expect(all).not.toContain('Tapping');
    expect(all).not.toContain('Counterboring');
    expect(all).not.toContain('Countersinking');
    expect(all).not.toContain('Reaming');
  });

  it('does not add a general Inspection line of its own', () => {
    const r = composeFeatureDrivenOperations(seccPart(), CTX);
    expect(names(r.postForm)).not.toContain('Inspection');
  });
});

describe('composeFeatureDrivenOperations — gating is driven by real features', () => {
  it('adds Hole Extrusion only when an extruded flange was detected', () => {
    const withFlange = composeFeatureDrivenOperations(
      seccPart({
        extrudedFlangeCount: 2,
        burringCycleTimeSecFromCalculator: 6,
        burringCalculatorId: 'b',
      }),
      CTX,
    );
    expect(names(withFlange.preForm)).toContain('Hole Extrusion (Burring)');
  });

  it('adds Tapping only when the part has thread features', () => {
    const threaded = composeFeatureDrivenOperations(
      seccPart({
        threads: [{ size: 'M3', count: 2 }],
        tappingCycleTimeSecFromCalculator: 4,
        tappingCalculatorId: 't',
      }),
      CTX,
    );
    expect(names(threaded.preForm)).toContain('Tapping');
  });

  it('adds Counterboring and Countersinking only for their own detected groups', () => {
    const bored = composeFeatureDrivenOperations(
      seccPart({
        counterboreCount: 3,
        counterboreCycleTimeSecFromCalculator: 9,
        counterboreCalculatorId: 'c',
      }),
      CTX,
    );
    expect(names(bored.postForm)).toContain('Counterboring');
    expect(names(bored.postForm)).not.toContain('Countersinking');
  });

  it('adds Reaming only when a real tight-tolerance callout exists', () => {
    const loose = composeFeatureDrivenOperations(
      seccPart({ tightestToleranceMm: 0.5 }),
      CTX,
    );
    expect(names(loose.postForm)).not.toContain('Reaming');

    const tight = composeFeatureDrivenOperations(
      seccPart({
        tightestToleranceMm: 0.01,
        reamCycleTimeSecFromCalculator: 12,
        reamCalculatorId: 'r',
      }),
      CTX,
    );
    expect(names(tight.postForm)).toContain('Reaming');
  });

  it('places hole extrusion and tapping BEFORE forming, finishing after', () => {
    const r = composeFeatureDrivenOperations(
      seccPart({
        extrudedFlangeCount: 1,
        burringCycleTimeSecFromCalculator: 6,
        burringCalculatorId: 'b',
        threads: [{ size: 'M3', count: 2 }],
        tappingCycleTimeSecFromCalculator: 4,
        tappingCalculatorId: 't',
      }),
      CTX,
    );
    expect(names(r.preForm)).toEqual(['Hole Extrusion (Burring)', 'Tapping']);
    expect(names(r.postForm)).toEqual(['Deburring', 'PEM Insertion']);
  });
});

describe('composeOperationSequence — the final operation sequence', () => {
  const line = (process: string): ProcessLineCost =>
    ({
      process,
      machineClass: 'x',
      machineName: null,
      commodityCode: null,
      setupCost: 0,
      runCost: 0,
      totalCost: 0,
      cycleTimeMin: 1,
      hourlyRate: 10,
      rateSource: 'mhr_database',
    }) as ProcessLineCost;

  const featureDriven = {
    preForm: [line('Hole Extrusion (Burring)'), line('Tapping')],
    postForm: [line('Deburring'), line('PEM Insertion'), line('Inspection')],
    warnings: [],
    cycleMinutes: { tappingMin: 1, deburrMin: 1 },
  };

  it('wraps a cutting route: cut, flat-state ops, bend, finishing', () => {
    expect(
      names(
        composeOperationSequence({
          coreCutting: [line('Laser Cutting')],
          coreForming: [line('Press Brake')],
          featureDriven,
        }),
      ),
    ).toEqual([
      'Laser Cutting',
      'Hole Extrusion (Burring)',
      'Tapping',
      'Press Brake',
      'Deburring',
      'PEM Insertion',
      'Inspection',
    ]);
  });

  it('charges no separate Press Brake on a forming route that bends in-process', () => {
    const seq = composeOperationSequence({
      coreCutting: [line('Standard Press')],
      coreForming: [],
      featureDriven,
    });
    expect(names(seq)).not.toContain('Press Brake');
    expect(names(seq)).toEqual([
      'Standard Press',
      'Hole Extrusion (Burring)',
      'Tapping',
      'Deburring',
      'PEM Insertion',
      'Inspection',
    ]);
  });

  it('emits each operation exactly once — no double charging', () => {
    const seq = names(
      composeOperationSequence({
        coreCutting: [line('Laser Cutting')],
        coreForming: [line('Press Brake')],
        featureDriven,
      }),
    );
    expect(new Set(seq).size).toBe(seq.length);
  });
});

describe('Tapping is gated on real thread features, never hole size', () => {
  it('does not tap a small hole that has no thread callout', () => {
    const r = composeFeatureDrivenOperations(seccPart({ threads: [] }), CTX);
    expect([...names(r.preForm), ...names(r.postForm)]).not.toContain('Tapping');
  });

  it('taps when the drawing carries a real thread feature', () => {
    const r = composeFeatureDrivenOperations(
      seccPart({ threads: [{ size: 'M3', pitch: 0.5, count: 2 }] as never }),
      CTX,
    );
    expect(names(r.preForm)).toContain('Tapping');
  });

  it('does not tap small holes in thin sheet when no thread exists', () => {
    const r = composeFeatureDrivenOperations(
      seccPart({ threads: [], holeCount: 12, sheetThicknessMm: 1.5 } as never),
      CTX,
    );
    expect([...names(r.preForm), ...names(r.postForm)]).not.toContain('Tapping');
  });

  it('charges nothing for tapping when there are no threads', () => {
    const r = composeFeatureDrivenOperations(seccPart({ threads: [] }), CTX);
    const tapping = [...r.preForm, ...r.postForm].filter((l) => l.process === 'Tapping');
    expect(tapping).toHaveLength(0);
  });
});

describe('through-holes are produced by the blank-cutting operation', () => {
  it('creates no separate hole-making operation for plain through-holes', () => {
    const r = composeFeatureDrivenOperations(seccPart({ holeCount: 4 }), CTX);
    const all = [...names(r.preForm), ...names(r.postForm)];
    for (const op of [
      'Drilling',
      'Hole Making',
      'Piercing',
      'Punching',
      'Hole Extrusion (Burring)',
    ]) {
      expect(all).not.toContain(op);
    }
  });

  it('scales no operation with hole count on its own', () => {
    const few = composeFeatureDrivenOperations(seccPart({ holeCount: 4 }), CTX);
    const many = composeFeatureDrivenOperations(seccPart({ holeCount: 400 }), CTX);
    expect(names(many.preForm)).toEqual(names(few.preForm));
    expect(names(many.postForm)).toEqual(names(few.postForm));
  });

  it('gives a detected extruded flange its own forming operation, ahead of forming', () => {
    const r = composeFeatureDrivenOperations(
      seccPart({
        extrudedFlangeCount: 1,
        burringCycleTimeSecFromCalculator: 6,
        burringCalculatorId: 'b',
      }),
      CTX,
    );
    expect(names(r.preForm)).toContain('Hole Extrusion (Burring)');
    expect(names(r.postForm)).not.toContain('Hole Extrusion (Burring)');
    const without = composeFeatureDrivenOperations(
      seccPart({ extrudedFlangeCount: 0 }),
      CTX,
    );
    expect(names(without.preForm)).not.toContain('Hole Extrusion (Burring)');
  });
});
