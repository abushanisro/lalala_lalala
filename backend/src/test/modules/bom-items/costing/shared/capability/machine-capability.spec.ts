import {
  blankCutoutsOf,
  blankHoleDiametersOf,
  checkMachineCapability,
  outlineIsRectangle,
} from '../../../../../../modules/bom-items/costing/shared/capability/machine-capability';
import { nonFerrousBaseMetal } from '../../../../../../modules/bom-items/costing/shared/capability/machine-selection/physics';
import type { PartGeometryForCapability } from '../../../../../../modules/bom-items/costing/shared/capability/machine-capability';
import { EMPTY_CAPABILITY } from '../../../../../../modules/bom-items/costing/shared/capability/machine-selection/seed-registry';
import type { MachineCapability } from '../../../../../../modules/bom-items/costing/shared/capability/machine-selection/seed-registry';

function geometry(
  overrides: Partial<PartGeometryForCapability> = {},
): PartGeometryForCapability {
  return {
    sheetThicknessMm: 3,
    flatPatternLengthMm: 500,
    flatPatternWidthMm: 300,
    ...overrides,
  };
}

function capability(overrides: Partial<MachineCapability> = {}): MachineCapability {
  return { ...EMPTY_CAPABILITY, ...overrides };
}

describe('checkMachineCapability — turret punch tonnage', () => {
  it('is capable when the real TPP force is within the registered machine tonnage', () => {
    const g = geometry({ punchCutLengthMm: 100, materialShearStrengthMpa: 400 });
    const result = checkMachineCapability('turret_punch', 'SM-PUNCH-CNC', g);
    expect(result.capable).toBe(true);
    expect(result.estimatedTonnage).toBeCloseTo(15.28, 1);
  });

  it('fails with TONNAGE_EXCEEDED (punch force wording) when the real force exceeds the machine rating', () => {
    const g = geometry({ punchCutLengthMm: 500, materialShearStrengthMpa: 400 });
    const result = checkMachineCapability('turret_punch', 'SM-PUNCH-CNC', g);
    expect(result.capable).toBe(false);
    expect(result.reasonCodes).toContain('TONNAGE_EXCEEDED');
    expect(result.reasons.some((r) => r.includes('punch force'))).toBe(true);
  });

  it('skips the tonnage check (assumed capable on that axis) when shear strength or cut length is missing', () => {
    const g = geometry({ punchCutLengthMm: null, materialShearStrengthMpa: null });
    const result = checkMachineCapability('turret_punch', 'SM-PUNCH-CNC', g);
    expect(result.estimatedTonnage).toBeNull();
    expect(result.reasonCodes).not.toContain('TONNAGE_EXCEEDED');
  });

  it('still enforces the flat turret thickness limit independently of tonnage', () => {
    const g = geometry({
      sheetThicknessMm: 8,
      punchCutLengthMm: 50,
      materialShearStrengthMpa: 300,
    });
    const result = checkMachineCapability('turret_punch', 'SM-PUNCH-CNC', g);
    expect(result.capable).toBe(false);
    expect(result.reasonCodes).toContain('CLASS_THICKNESS_LIMIT');
  });
});

describe('checkMachineCapability — CNC turning (real per-machine chuck swing / bar length)', () => {
  function cncGeometry(
    overrides: Partial<PartGeometryForCapability> = {},
  ): PartGeometryForCapability {
    return {
      sheetThicknessMm: 0,
      flatPatternLengthMm: null,
      flatPatternWidthMm: null,
      ...overrides,
    };
  }

  it('is capable when real part diameter/length are within the real machine chuck swing/bar length', () => {
    const cap = capability({ maxDiameterMm: 700, maxLengthMm: 3000 });
    const g = cncGeometry({ partDiameterMm: 200, partLengthMm: 500 });
    const result = checkMachineCapability('2_axis_lathe', null, g, cap, 'imported');
    expect(result.capable).toBe(true);
  });

  it('fails when the real part diameter exceeds the real machine chuck swing', () => {
    const cap = capability({ maxDiameterMm: 100, maxLengthMm: 3000 });
    const g = cncGeometry({ partDiameterMm: 200, partLengthMm: 500 });
    const result = checkMachineCapability('2_axis_lathe', null, g, cap, 'imported');
    expect(result.capable).toBe(false);
    expect(result.reasons.some((r) => r.includes('swing capacity'))).toBe(true);
  });

  it('fails when the real part length exceeds the real machine bar/turning length', () => {
    const cap = capability({ maxDiameterMm: 700, maxLengthMm: 400 });
    const g = cncGeometry({ partDiameterMm: 50, partLengthMm: 500 });
    const result = checkMachineCapability('2_axis_lathe', null, g, cap, 'imported');
    expect(result.capable).toBe(false);
    expect(result.reasons.some((r) => r.includes('turning length'))).toBe(true);
  });

  it('never applies the turning diameter/length check to a milling class', () => {
    const cap = capability({
      maxDiameterMm: 100,
      maxLengthMm: 400,
      maxXMm: 2000,
      maxYMm: 2000,
      maxZMm: 2000,
    });
    const g = cncGeometry({
      partDiameterMm: 200,
      partLengthMm: 500,
      partWidthMm: 200,
      partHeightMm: 200,
    });
    const result = checkMachineCapability('3_axis_mill', null, g, cap, 'imported');
    expect(result.capable).toBe(true);
  });

  it('assumes capable (no failure) when real capability data is genuinely absent, not fabricated', () => {
    const cap = capability({ maxDiameterMm: null, maxLengthMm: null });
    const g = cncGeometry({ partDiameterMm: 200, partLengthMm: 500 });
    const result = checkMachineCapability('2_axis_lathe', null, g, cap, 'imported');
    expect(result.capable).toBe(true);
  });
});

describe('checkMachineCapability — CNC milling (real per-machine table travel, incl. Z-axis)', () => {
  function cncGeometry(
    overrides: Partial<PartGeometryForCapability> = {},
  ): PartGeometryForCapability {
    return {
      sheetThicknessMm: 0,
      flatPatternLengthMm: null,
      flatPatternWidthMm: null,
      ...overrides,
    };
  }

  it('is capable when the real part envelope fits real machine table travel on all 3 axes', () => {
    const cap = capability({ maxXMm: 2133.6, maxYMm: 2133.6, maxZMm: 1219 });
    const g = cncGeometry({ partLengthMm: 500, partWidthMm: 400, partHeightMm: 300 });
    const result = checkMachineCapability('3_axis_mill', null, g, cap, 'imported');
    expect(result.capable).toBe(true);
  });

  it('allows length/width to swap orientation to fit the bed (part can be rotated in X/Y before fixturing)', () => {
    const cap = capability({ maxXMm: 600, maxYMm: 2200 });
    const g = cncGeometry({ partLengthMm: 2000, partWidthMm: 500 });
    const result = checkMachineCapability('3_axis_mill', null, g, cap, 'imported');
    expect(result.capable).toBe(true);
  });

  it('fails on real X/Y table travel when the part does not fit either orientation', () => {
    const cap = capability({ maxXMm: 500, maxYMm: 500 });
    const g = cncGeometry({ partLengthMm: 2000, partWidthMm: 500 });
    const result = checkMachineCapability('3_axis_mill', null, g, cap, 'imported');
    expect(result.capable).toBe(false);
    expect(result.reasons.some((r) => r.includes('table travel'))).toBe(true);
  });

  it('fails on real Z-axis travel — the first Z-axis check this function has ever had', () => {
    const cap = capability({ maxXMm: 2000, maxYMm: 2000, maxZMm: 300 });
    const g = cncGeometry({ partLengthMm: 500, partWidthMm: 400, partHeightMm: 600 });
    const result = checkMachineCapability('3_axis_mill', null, g, cap, 'imported');
    expect(result.capable).toBe(false);
    expect(result.reasons.some((r) => r.includes('Z-axis'))).toBe(true);
  });

  it('applies the same real envelope check to 4_axis_mill/5_axis_mill', () => {
    const cap = capability({ maxXMm: 500, maxYMm: 500, maxZMm: 500 });
    const g = cncGeometry({ partLengthMm: 2000, partWidthMm: 2000, partHeightMm: 2000 });
    for (const cls of ['4_axis_mill', '5_axis_mill'] as const) {
      const result = checkMachineCapability(cls, null, g, cap, 'imported');
      expect(result.capable).toBe(false);
    }
  });
});

describe('checkMachineCapability — press brake recommended force', () => {
  const g = () =>
    geometry({ sheetThicknessMm: 2, bendLengthMm: 1000, materialUtsMpa: 410 });

  it('reports the recommended force (theoretical x 1.25) as the estimated tonnage', () => {
    const result = checkMachineCapability(
      'press_brake',
      null,
      g(),
      capability({ maxTonnage: 100 }),
    );
    expect(result.estimatedTonnage).toBeCloseTo(17.38, 2);
  });

  it('passes a machine rated exactly at the recommended force (no extra 15% on top)', () => {
    const result = checkMachineCapability(
      'press_brake',
      null,
      g(),
      capability({ maxTonnage: 17.38 }),
    );
    expect(result.reasonCodes).not.toContain('TONNAGE_EXCEEDED');
  });

  it('fails a machine rated just below the recommended force, naming it', () => {
    const result = checkMachineCapability(
      'press_brake',
      null,
      g(),
      capability({ maxTonnage: 17.3 }),
    );
    expect(result.reasonCodes).toContain('TONNAGE_EXCEEDED');
    expect(result.reasons.some((r) => r.includes('Recommended bend force 17.38t'))).toBe(
      true,
    );
  });
});

describe('checkMachineCapability — press brake tonnage (no regression)', () => {
  it('still computes bend tonnage the same way, unaffected by the turret change', () => {
    const g = geometry({ bendLengthMm: 500, materialUtsMpa: 410 });
    const result = checkMachineCapability('press_brake', 'SM-BRAKE-80T', g);
    expect(result.estimatedTonnage).not.toBeNull();
    expect(result.reasons.every((r) => !r.includes('punch force'))).toBe(true);
  });
});

describe('checkMachineCapability — real per-machine capability (P0.1)', () => {
  it('rejects a job the real machine cannot bend, even with no commodity code — the confirmed live defect', () => {
    const g = geometry({
      sheetThicknessMm: 10,
      bendLengthMm: 3000,
      materialUtsMpa: 410,
      flatPatternLengthMm: 3000,
      flatPatternWidthMm: 1500,
    });
    const oldResult = checkMachineCapability('press_brake', null, g);
    expect(oldResult.capable).toBe(true);

    const realCap = capability({
      maxTonnage: 200,
      maxLengthMm: 4000,
      maxThicknessMm: 20,
    });
    const newResult = checkMachineCapability('press_brake', null, g, realCap);
    expect(newResult.capable).toBe(false);
    expect(newResult.reasonCodes).toContain('TONNAGE_EXCEEDED');
    expect(newResult.confidence).toBe('high');
  });

  it('judges a real machine whose commodity code is not in the static registry on its own real numbers, not a default-capable guess', () => {
    const g = geometry({
      sheetThicknessMm: 12,
      flatPatternLengthMm: 2000,
      flatPatternWidthMm: 1000,
    });
    const oldResult = checkMachineCapability('press_brake', 'BEND-BRAKE-01', g);
    expect(oldResult.capable).toBe(true);

    const realCap = capability({ maxThicknessMm: 8 });
    const newResult = checkMachineCapability('press_brake', 'BEND-BRAKE-01', g, realCap);
    expect(newResult.capable).toBe(false);
    expect(newResult.reasonCodes).toContain('THICKNESS_EXCEEDED');
  });

  it('honors material-family-specific laser thickness limits instead of the flat generic limit', () => {
    const g = geometry({
      sheetThicknessMm: 10,
      materialGrade: 'SS304',
      flatPatternLengthMm: 1000,
      flatPatternWidthMm: 500,
    });
    const realCap = capability({
      maxThicknessMm: 20,
      maxThicknessSsMm: 6,
      maxXMm: 4000,
      maxYMm: 2000,
    });
    const result = checkMachineCapability('fiber_laser', 'SM-LASER-4K', g, realCap);
    expect(result.capable).toBe(false);
    expect(result.reasonCodes).toContain('THICKNESS_EXCEEDED');
  });

  it('fits a laser job within the real material-specific thickness limit and real bed', () => {
    const g = geometry({
      sheetThicknessMm: 4,
      materialGrade: 'SS304',
      flatPatternLengthMm: 1000,
      flatPatternWidthMm: 500,
    });
    const realCap = capability({
      maxThicknessMm: 20,
      maxThicknessSsMm: 6,
      maxXMm: 4000,
      maxYMm: 2000,
    });
    const result = checkMachineCapability('fiber_laser', 'SM-LASER-4K', g, realCap);
    expect(result.capable).toBe(true);
    expect(result.confidence).toBe('high');
  });

  it('checks the real bed footprint rotation-aware, like machine-selection/selector.ts does', () => {
    const g = geometry({
      sheetThicknessMm: 2,
      flatPatternLengthMm: 1900,
      flatPatternWidthMm: 900,
    });
    const realCap = capability({ maxThicknessMm: 10, maxXMm: 1000, maxYMm: 2200 });
    const result = checkMachineCapability('fiber_laser', 'SM-LASER-2K', g, realCap);
    expect(result.capable).toBe(true);
  });

  it('falls back to the static registry unchanged when no real capability is available', () => {
    const g = geometry();
    const result = checkMachineCapability('fiber_laser', 'SM-LASER-2K', g);
    expect(result.capable).toBe(true);
    expect(result.confidence).toBe('high');
  });

  it('reports medium confidence (with a verify-against-plate caveat) when capability came from a name-matched seed guess, not real DB data', () => {
    const g = geometry({ sheetThicknessMm: 4 });
    const realCap = capability({ maxThicknessMm: 8, maxXMm: 3000, maxYMm: 1500 });
    const result = checkMachineCapability(
      'fiber_laser',
      'SM-LASER-2K',
      g,
      realCap,
      'seed',
    );
    expect(result.capable).toBe(true);
    expect(result.confidence).toBe('medium');
    expect(result.reasons.some((r) => r.includes('verify against machine plate'))).toBe(
      true,
    );
  });

  it('reports low confidence (with a no-data caveat) when capability is only a conservative class-wide default', () => {
    const g = geometry({ sheetThicknessMm: 4 });
    const realCap = capability({ maxThicknessMm: 8, maxXMm: 3000, maxYMm: 1500 });
    const result = checkMachineCapability(
      'fiber_laser',
      'SM-LASER-2K',
      g,
      realCap,
      'default_class',
    );
    expect(result.capable).toBe(true);
    expect(result.confidence).toBe('low');
    expect(result.reasons.some((r) => r.includes('conservative class defaults'))).toBe(
      true,
    );
  });

  it('reports high confidence for real imported DB data, distinct from a guess even when both pass the same geometry', () => {
    const g = geometry({ sheetThicknessMm: 4 });
    const realCap = capability({ maxThicknessMm: 8, maxXMm: 3000, maxYMm: 1500 });
    const result = checkMachineCapability(
      'fiber_laser',
      'SM-LASER-2K',
      g,
      realCap,
      'imported',
    );
    expect(result.capable).toBe(true);
    expect(result.confidence).toBe('high');
  });
});

describe('checkMachineCapability — straight cuts only', () => {
  it('a shear or cut-to-length line cannot cut a blank with holes or cut-outs', () => {
    for (const machineClass of ['shear', 'cut_to_length']) {
      const result = checkMachineCapability(
        machineClass,
        null,
        geometry({ internalCutouts: 5 }),
      );
      expect(result.capable).toBe(false);
      expect(result.reasonCodes).toContain('STRAIGHT_CUTS_ONLY');
      expect(result.reasons[0]).toContain('5 holes and cut-outs');
    }
  });

  it('a shear cannot cut an outline that is not a rectangle', () => {
    const result = checkMachineCapability(
      'shear',
      null,
      geometry({ internalCutouts: 0, outlineRectangular: false }),
    );
    expect(result.capable).toBe(false);
    expect(result.reasons[0]).toContain('not a rectangle');
  });

  it('a shear cuts a plain rectangle, and a laser cuts any blank', () => {
    expect(
      checkMachineCapability(
        'shear',
        null,
        geometry({ internalCutouts: 0, outlineRectangular: true }),
      ).capable,
    ).toBe(true);
    expect(
      checkMachineCapability(
        'fiber_laser',
        null,
        geometry({ internalCutouts: 5, outlineRectangular: false }),
      ).reasonCodes,
    ).not.toContain('STRAIGHT_CUTS_ONLY');
  });
});

describe('outlineIsRectangle', () => {
  it('tells a rectangle from a notched or rounded outline, and says nothing without one', () => {
    expect(
      outlineIsRectangle([
        [0, 0],
        [160, 0],
        [160, 80],
        [0, 80],
      ]),
    ).toBe(true);
    expect(
      outlineIsRectangle([
        [0, 0],
        [160, 0],
        [160, 80],
        [20, 80],
        [0, 60],
      ]),
    ).toBe(false);
    expect(outlineIsRectangle(null)).toBeNull();
    expect(
      outlineIsRectangle([
        [0, 0],
        [1, 1],
      ]),
    ).toBeNull();
  });
});

describe('checkMachineCapability — oxy-fuel', () => {
  it('cuts carbon steel and refuses aluminium, copper and stainless', () => {
    expect(
      checkMachineCapability(
        'oxyfuel_cut',
        null,
        geometry({ materialGrade: 'IS 2062 E250' }),
      ).capable,
    ).toBe(true);
    for (const materialGrade of [
      'Generic Aluminum, ANSI 6101',
      'Generic Copper, UNS C11000 (ETP)',
      'Stainless Steel 304',
    ]) {
      const result = checkMachineCapability(
        'oxyfuel_cut',
        null,
        geometry({ materialGrade }),
      );
      expect(result.capable).toBe(false);
      expect(result.reasonCodes).toContain('MATERIAL_NOT_CUT');
    }
  });
});

describe("checkMachineCapability — the cutter must make the blank's holes", () => {
  it('plasma cannot cut a hole under 1.5 x the plate thickness, and cuts larger ones', () => {
    const small = checkMachineCapability(
      'plasma_cut',
      null,
      geometry({ sheetThicknessMm: 4, holeDiametersMm: [3, 12] }),
    );
    expect(small.capable).toBe(false);
    expect(small.reasonCodes).toContain('HOLE_TOO_SMALL');
    expect(small.reasons[0]).toContain('3 mm hole is under 6 mm in 4 mm plate');
    expect(
      checkMachineCapability(
        'plasma_cut',
        null,
        geometry({ sheetThicknessMm: 4, holeDiametersMm: [6, 12] }),
      ).capable,
    ).toBe(true);
    expect(
      checkMachineCapability('plasma_cut', null, geometry({ holeDiametersMm: [] }))
        .capable,
    ).toBe(true);
  });

  it('a laser is not held to the plasma rule', () => {
    expect(
      checkMachineCapability(
        'fiber_laser',
        null,
        geometry({ sheetThicknessMm: 4, holeDiametersMm: [2] }),
      ).reasonCodes,
    ).not.toContain('HOLE_TOO_SMALL');
  });

  it('a turret punch makes a hole only as small as the material strength allows (tblMinHoleDiameterRatio)', () => {
    const steel = geometry({
      sheetThicknessMm: 2,
      materialUtsMpa: 400,
      holeDiametersMm: [3.5],
    });
    const refused = checkMachineCapability('turret_punch', null, steel);
    expect(refused.capable).toBe(false);
    expect(refused.reasons[0]).toContain('2 x the thickness at 400 MPa');
    expect(
      checkMachineCapability('turret_punch', null, { ...steel, holeDiametersMm: [4] })
        .capable,
    ).toBe(true);
    expect(
      checkMachineCapability('plasma_punch', null, { ...steel, materialUtsMpa: 200 })
        .capable,
    ).toBe(true);
  });

  it('says it cannot judge a punched hole when the material strength is not on file', () => {
    const result = checkMachineCapability(
      'turret_punch',
      null,
      geometry({ sheetThicknessMm: 2, holeDiametersMm: [3] }),
    );
    expect(result.capable).toBe(false);
    expect(result.reasonCodes).toContain('INPUT_MISSING');
  });

  it('applies the rules even when the blank size is unknown', () => {
    const result = checkMachineCapability(
      'plasma_cut',
      null,
      geometry({
        flatPatternLengthMm: null,
        flatPatternWidthMm: null,
        sheetThicknessMm: 3,
        holeDiametersMm: [2.5],
      }),
    );
    expect(result.capable).toBe(false);
    expect(result.reasonCodes).toEqual(['HOLE_TOO_SMALL']);
  });
});

describe('checkMachineCapability — a shear needs to know the blank', () => {
  it('is not judged capable when the holes or the outline are unknown', () => {
    const noCutouts = checkMachineCapability(
      'shear',
      null,
      geometry({ outlineRectangular: true }),
    );
    expect(noCutouts.capable).toBe(false);
    expect(noCutouts.reasonCodes).toEqual(['INPUT_MISSING']);
    const noOutline = checkMachineCapability(
      'shear',
      null,
      geometry({ internalCutouts: 0 }),
    );
    expect(noOutline.capable).toBe(false);
    expect(noOutline.reasons[0]).toContain('outline is not known');
  });
});

describe('checkMachineCapability — oxy-fuel and non-ferrous metals', () => {
  it('refuses titanium and nickel alloys, and still cuts an alloy steel', () => {
    for (const materialGrade of ['Generic Titanium, Ti-6Al-4V', 'Inconel 718']) {
      const result = checkMachineCapability(
        'oxyfuel_cut',
        null,
        geometry({ materialGrade }),
      );
      expect(result.capable).toBe(false);
      expect(result.reasonCodes).toContain('MATERIAL_NOT_CUT');
    }
    expect(
      checkMachineCapability(
        'oxyfuel_cut',
        null,
        geometry({ materialGrade: 'AISI 4140' }),
      ).capable,
    ).toBe(true);
  });
});

describe('nonFerrousBaseMetal', () => {
  it('names a titanium, nickel, magnesium or zinc base, not a steel alloyed with one', () => {
    expect(nonFerrousBaseMetal('Generic Titanium, Ti-6Al-4V')).toBe(true);
    expect(nonFerrousBaseMetal('Ti-6Al-4V')).toBe(true);
    expect(nonFerrousBaseMetal('Inconel 718')).toBe(true);
    expect(nonFerrousBaseMetal('Magnesium AZ31B')).toBe(true);
    expect(nonFerrousBaseMetal('Steel, Ni-Cr-Mo, AISI 4340')).toBe(false);
    expect(nonFerrousBaseMetal('AISI 4140')).toBe(false);
    expect(nonFerrousBaseMetal(null)).toBe(false);
  });
});

describe("the blank's holes and cut-outs, as the cutters are judged on them", () => {
  it('counts holes, slots and internal profiles of a CAD blank, not its outer profile', () => {
    const summary = {
      holeCount: 4,
      holeDiameters: [3, 3, 5, 5],
      slotCount: 1,
      internalProfileCount: 2,
      pierceCount: 8,
    };
    expect(blankCutoutsOf(summary)).toBe(7);
    expect(blankHoleDiametersOf(summary)).toEqual([3, 3, 5, 5]);
    expect(blankCutoutsOf({ holeCount: 0, holeDiameters: [], pierceCount: 1 })).toBe(0);
  });

  it("takes a drawing's flat blank holes when there are no CAD holes", () => {
    const summary = {
      flatPatternHolesMm: [
        { cx_mm: 10, cy_mm: 10, diameter_mm: 9 },
        { cx_mm: 40, cy_mm: 10, diameter_mm: 11 },
      ],
    };
    expect(blankCutoutsOf(summary)).toBe(2);
    expect(blankHoleDiametersOf(summary)).toEqual([9, 11]);
  });

  it('is unknown when nothing about the holes was measured', () => {
    expect(blankCutoutsOf({ pierceCount: 3 })).toBeNull();
    expect(blankHoleDiametersOf({ pierceCount: 3 })).toBeNull();
    expect(blankCutoutsOf(null)).toBeNull();
  });
});
