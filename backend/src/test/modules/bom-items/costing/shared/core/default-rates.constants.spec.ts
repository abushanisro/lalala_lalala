import {
  classifyInspectionResource,
  estimateBendTonnage,
  recommendedBendTonnage,
  bendShoulderWidthMm,
  classifyMaterialFamily,
  resolveBendRadiusMinFactor,
  BEND_COEFFICIENT,
  BEND_RECOMMENDED_FORCE_FACTOR,
  resolveUtsMpa,
} from '../../../../../../modules/bom-items/costing/shared/core/default-rates.constants';

describe('classifyInspectionResource', () => {
  it('classifies an explicit machine_class=cmm row as CMM even when the name has no CMM-indicating word', () => {
    expect(
      classifyInspectionResource('cmm', 'Axiom Zenith 1000 (X1500 x Y1000 x Z1000)'),
    ).toBe('CMM');
  });

  it('classifies a known manual-inspection resource as MANUAL_INSPECTION even when machine_class is (over-broadly) cmm', () => {
    expect(classifyInspectionResource('cmm', 'Manual Inspection')).toBe(
      'MANUAL_INSPECTION',
    );
  });

  it('does not classify a known manual-inspection resource as CMM (excluded from CMM-specific pricing)', () => {
    expect(classifyInspectionResource('cmm', 'Manual Inspection')).not.toBe('CMM');
  });

  it('classifies "Manual Inspection Bench" as MANUAL_INSPECTION too', () => {
    expect(classifyInspectionResource('cmm', 'Manual Inspection Bench')).toBe(
      'MANUAL_INSPECTION',
    );
  });

  it('falls back to the CMM name-pattern heuristic when machine_class is null', () => {
    expect(classifyInspectionResource(null, 'CMM (X1500×Y1000×Z1000)')).toBe('CMM');
  });

  it('falls back to the CMM name-pattern heuristic when machine_class is undefined', () => {
    expect(classifyInspectionResource(undefined, 'Zeiss Contura G2 CMM')).toBe('CMM');
  });

  it('does not let a CMM-looking name override an explicit non-CMM machine_class', () => {
    expect(classifyInspectionResource('turret_punch', 'CMM Deluxe 3000')).toBe('OTHER');
  });

  it('returns OTHER for null machine_class and a name matching neither pattern', () => {
    expect(classifyInspectionResource(null, 'Generic 30 Ton Press')).toBe('OTHER');
  });
});

describe('press brake tonnage (Bending calculator formula)', () => {
  it('uses the calculator constants: coefficient 1.33, recommended = theoretical x 1.25', () => {
    expect(BEND_COEFFICIENT).toBe(1.33);
    expect(BEND_RECOMMENDED_FORCE_FACTOR).toBe(1.25);
    expect(bendShoulderWidthMm(1.6)).toBeCloseTo(12.8, 10);
  });

  it('theoretical force for 1.6 mm SECC, 1 m bend = 7.32 t', () => {
    expect(estimateBendTonnage(270, 1.6, 1000)).toBeCloseTo(7.32, 2);
  });

  it('recommended force is theoretical x 1.25', () => {
    expect(recommendedBendTonnage(270, 1.6, 1000)).toBeCloseTo(9.15, 2);
  });

  it('scales linearly with bend length and UTS, with thickness (t^2 / 8t = t/8)', () => {
    const base = estimateBendTonnage(400, 2, 1000)!;
    expect(estimateBendTonnage(400, 2, 2000)).toBeCloseTo(base * 2, 2);
    expect(estimateBendTonnage(800, 2, 1000)).toBeCloseTo(base * 2, 2);
    expect(estimateBendTonnage(400, 4, 1000)).toBeCloseTo(base * 2, 2);
  });

  it.each([
    ['zero thickness', 400, 0, 1000],
    ['negative thickness', 400, -1, 1000],
    ['zero bend length', 400, 2, 0],
    ['null UTS (grade not on file)', null, 2, 1000],
    ['zero UTS', 0, 2, 1000],
  ])('returns null (never a guessed tonnage) for %s', (_label, uts, t, len) => {
    expect(
      estimateBendTonnage(uts as number | null, t as number, len as number),
    ).toBeNull();
    expect(
      recommendedBendTonnage(uts as number | null, t as number, len as number),
    ).toBeNull();
  });
});

describe('resolveUtsMpa', () => {
  it.each([
    ['Aluminum, ANSI 6061', 310],
    ['Generic Aluminum, ANSI 6061', 310],
    ['Aluminum, ANSI 5052', 230],
    ['Generic Stainless Steel, AISI 304', 620],
    ['Generic Stainless Steel, AISI 316', 580],
    ['Generic Stainless Steel, AISI 316L', 560],
  ])('reads the alloy off the catalog name %s', (grade, uts) => {
    expect(resolveUtsMpa(grade)).toBe(uts);
  });

  it.each([
    'Generic Stainless Steel, AISI 304L',
    'Generic Stainless Steel, AISI 316Ti',
    'Aluminum, AA 3105',
    'Generic Stainless Steel, 310',
  ])('returns null for %s (no approved family value)', (grade) => {
    expect(resolveUtsMpa(grade)).toBeNull();
  });

  it('never reads SS316L as SS316 in compact grades', () => {
    expect(resolveUtsMpa('SS316L')).toBe(560);
    expect(resolveUtsMpa('SS316')).toBe(580);
  });

  it('keeps matching compound grade strings', () => {
    expect(resolveUtsMpa('IS2062 E250 CRCA')).toBe(370);
    expect(resolveUtsMpa('AL6061-T6')).toBe(310);
    expect(resolveUtsMpa(null)).toBeNull();
  });
});

describe('stainless detection is shared by every classifier', () => {
  it.each(['SUS304', '304', '316L', 'SS 201', 'AISI 430', 'Stainless 321'])(
    '%s is stainless',
    (g) => {
      expect(classifyMaterialFamily(g)).toBe('stainless');
      expect(resolveBendRadiusMinFactor(g, 3)).toBe(2.0);
    },
  );
  it('does not read BRASS or a plain number as stainless', () => {
    expect(classifyMaterialFamily('Brass C360')).not.toBe('stainless');
    expect(classifyMaterialFamily('IS2062 3041')).not.toBe('stainless');
  });
});
