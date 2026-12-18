import {
  commonRotation,
  datumsOf,
  drawingFaceDirections,
  higherMillClass,
  oneSetupRequirement,
  positionTolerancesOf,
  drawingSetupApproaches,
} from '../../../../../modules/bom-items/costing/machining/one-setup-rule';
import { clampingsOnMill } from '../../../../../modules/bom-items/costing/machining/setup-axis-rule';

const tol = (stated: string, bandMm: number, characteristic = 'position') => ({
  stated,
  bandMm,
  characteristic,
  unsure: false,
});

describe('the one-setup rule (user decision 2026-12-09)', () => {
  it('reads the datums of a feature control frame, not its note', () => {
    expect(
      datumsOf('⌖ 0.05 A B C (36X Ø6.2 - 15 DEEP HELICOIL INSERT EQUI SP ON 609.6 PCD)'),
    ).toEqual(['A', 'B', 'C']);
    expect(datumsOf('position Ø0.05 A|B')).toEqual(['A', 'B']);
    expect(datumsOf('⌖ 0.1')).toEqual([]);
  });

  it('takes the position tolerances of a drawing reading, nothing it was unsure of', () => {
    expect(
      positionTolerancesOf([
        tol('⌖ 0.05 A B C (36X Ø6.2)', 0.05),
        tol('⊥ 0.5 A', 0.5, 'perpendicularity'),
        { ...tol('⌖ 0.02 A', 0.02), unsure: true },
      ]),
    ).toEqual([
      { zoneMm: 0.05, datums: ['A', 'B', 'C'], stated: '⌖ 0.05 A B C (36X Ø6.2)' },
    ]);
  });

  it('asks for a 5-axis mill for a deck with holes on five faces held to 0.05 mm from A B C', () => {
    const faces = drawingFaceDirections([
      'top',
      'bottom',
      'front',
      'back',
      'right',
      'top',
      null,
      'axis',
    ]);
    expect(faces).toHaveLength(5);
    const r = oneSetupRequirement(
      faces,
      positionTolerancesOf([
        tol('⌖ 0.1 A B C', 0.1),
        tol('⌖ 0.05 A B C (36X Ø6.2)', 0.05),
      ]),
    );
    expect(r.required).toBe('5_axis_mill');
    expect(r.reason).toContain(
      'features on 5 faces held to ⌖ 0.05 A B C (0.05 mm from A B C)',
    );
  });

  it('asks for a 4-axis mill when the faces all turn about one axis', () => {
    const faces = drawingFaceDirections(['top', 'bottom', 'front']);
    expect(commonRotation(faces)).not.toBeNull();
    expect(
      oneSetupRequirement(faces, [{ zoneMm: 0.03, datums: ['A'], stated: '⌖ 0.03 A' }])
        .required,
    ).toBe('4_axis_mill');
  });

  it('asks for nothing with fewer than three faces, a coarser tolerance, or no datum', () => {
    const five = drawingFaceDirections(['top', 'bottom', 'front', 'back', 'right']);
    expect(
      oneSetupRequirement(drawingFaceDirections(['top', 'bottom']), [
        { zoneMm: 0.02, datums: ['A'], stated: '⌖ 0.02 A' },
      ]).required,
    ).toBeNull();
    expect(
      oneSetupRequirement(five, [{ zoneMm: 0.1, datums: ['A'], stated: '⌖ 0.1 A' }])
        .required,
    ).toBeNull();
    expect(
      oneSetupRequirement(five, [{ zoneMm: 0.02, datums: [], stated: '⌖ 0.02' }])
        .required,
    ).toBeNull();
  });

  it('keeps the higher of two requirements', () => {
    expect(higherMillClass('4_axis_mill', '5_axis_mill')).toBe('5_axis_mill');
    expect(higherMillClass(null, '4_axis_mill')).toBe('4_axis_mill');
    expect(higherMillClass('5_axis_mill', null)).toBe('5_axis_mill');
    expect(higherMillClass(null, null)).toBeNull();
  });
});

describe('the setups of a part costed from its drawing: the faces its holes and features are on', () => {
  const housing = [
    'top',
    'bottom',
    'front',
    'back',
    'left',
    'right',
    null,
    'top',
    'unknown',
  ];

  it('each named face is one side to cut, once; a face the drawing does not name is none', () => {
    expect(drawingSetupApproaches(housing)).toHaveLength(6);
    expect(drawingSetupApproaches(['top', 'top', null])).toEqual([
      { axis: [0, 0, 1], principal: true },
    ]);
    expect(drawingSetupApproaches([null, 'axis'])).toEqual([]);
  });

  it('a part cut from all six sides is two clampings on a 5 axis mill, three on a 4 axis and six on a 3 axis (not 1, 2 and 3 whatever the part)', () => {
    const sides = drawingSetupApproaches(housing);
    expect(clampingsOnMill(sides, '5_axis_mill', 1)?.clampings).toBe(2);
    expect(clampingsOnMill(sides, '4_axis_mill', 1)?.clampings).toBe(3);
    expect(clampingsOnMill(sides, '3_axis_mill', 1)?.clampings).toBe(6);
  });

  it('a plate drilled from the top alone is one clamping on any mill', () => {
    const sides = drawingSetupApproaches(['top']);
    for (const mill of ['3_axis_mill', '4_axis_mill', '5_axis_mill'])
      expect(clampingsOnMill(sides, mill, 1)?.clampings).toBe(1);
  });
});
