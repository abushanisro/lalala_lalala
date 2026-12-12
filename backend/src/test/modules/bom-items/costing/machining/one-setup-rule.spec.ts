import {
  commonRotation, datumsOf, drawingFaceDirections, higherMillClass, oneSetupRequirement, positionTolerancesOf,
} from '../../../../../modules/bom-items/costing/machining/one-setup-rule';

const tol = (stated: string, bandMm: number, characteristic = 'position') => ({ stated, bandMm, characteristic, unsure: false });

describe('the one-setup rule (user decision 2026-12-09)', () => {
  it('reads the datums of a feature control frame, not its note', () => {
    expect(datumsOf('⌖ 0.05 A B C (36X Ø6.2 - 15 DEEP HELICOIL INSERT EQUI SP ON 609.6 PCD)')).toEqual(['A', 'B', 'C']);
    expect(datumsOf('position Ø0.05 A|B')).toEqual(['A', 'B']);
    expect(datumsOf('⌖ 0.1')).toEqual([]);
  });

  it('takes the position tolerances of a drawing reading, nothing it was unsure of', () => {
    expect(positionTolerancesOf([
      tol('⌖ 0.05 A B C (36X Ø6.2)', 0.05), tol('⊥ 0.5 A', 0.5, 'perpendicularity'), { ...tol('⌖ 0.02 A', 0.02), unsure: true },
    ])).toEqual([{ zoneMm: 0.05, datums: ['A', 'B', 'C'], stated: '⌖ 0.05 A B C (36X Ø6.2)' }]);
  });

  it('asks for a 5-axis mill for a deck with holes on five faces held to 0.05 mm from A B C', () => {
    const faces = drawingFaceDirections(['top', 'bottom', 'front', 'back', 'right', 'top', null, 'axis']);
    expect(faces).toHaveLength(5);
    const r = oneSetupRequirement(faces, positionTolerancesOf([tol('⌖ 0.1 A B C', 0.1), tol('⌖ 0.05 A B C (36X Ø6.2)', 0.05)]));
    expect(r.required).toBe('5_axis_mill');
    expect(r.reason).toContain('features on 5 faces held to ⌖ 0.05 A B C (0.05 mm from A B C)');
  });

  it('asks for a 4-axis mill when the faces all turn about one axis', () => {
    // Top, bottom and front: all square to the X axis.
    const faces = drawingFaceDirections(['top', 'bottom', 'front']);
    expect(commonRotation(faces)).not.toBeNull();
    expect(oneSetupRequirement(faces, [{ zoneMm: 0.03, datums: ['A'], stated: '⌖ 0.03 A' }]).required).toBe('4_axis_mill');
  });

  it('asks for nothing with fewer than three faces, a coarser tolerance, or no datum', () => {
    const five = drawingFaceDirections(['top', 'bottom', 'front', 'back', 'right']);
    expect(oneSetupRequirement(drawingFaceDirections(['top', 'bottom']), [{ zoneMm: 0.02, datums: ['A'], stated: '⌖ 0.02 A' }]).required).toBeNull();
    expect(oneSetupRequirement(five, [{ zoneMm: 0.1, datums: ['A'], stated: '⌖ 0.1 A' }]).required).toBeNull();
    expect(oneSetupRequirement(five, [{ zoneMm: 0.02, datums: [], stated: '⌖ 0.02' }]).required).toBeNull();
  });

  it('keeps the higher of two requirements', () => {
    expect(higherMillClass('4_axis_mill', '5_axis_mill')).toBe('5_axis_mill');
    expect(higherMillClass(null, '4_axis_mill')).toBe('4_axis_mill');
    expect(higherMillClass('5_axis_mill', null)).toBe('5_axis_mill');
    expect(higherMillClass(null, null)).toBeNull();
  });
});
