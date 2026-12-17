import { CONFIRMED_READINGS_KEY, confirmedReadingsOf } from '../../../../modules/bom-items/services/feature-tolerance.service';

// A confirmation is of a callout on one drawing and one model: the same files are never asked about twice, and another drawing or
// another model has its callouts looked at again.
describe('the confirmed callouts that hold for a part', () => {
  const confirmation = { stated: '.130 ±.003', category: 'tolerance', value: 0.0762, featureKeys: ['Slot:5'], drawing: 'p/2d/1_drawing.pdf', model: 'p/3d/1_part.step', confirmedBy: 'U1', confirmedAt: '2026-12-16T07:00:00.000Z' };
  const part = (over: Record<string, unknown> = {}) => ({ scenario_overrides: { [CONFIRMED_READINGS_KEY]: [confirmation] }, file_2d_path: 'p/2d/1_drawing.pdf', file_step_path: 'p/3d/1_part.step', file_3d_path: 'p/3d/1_part.stl', ...over });

  it('are the ones confirmed on the drawing and the model the part has now', () => {
    expect(confirmedReadingsOf(part())).toEqual([{ stated: '.130 ±.003', category: 'tolerance', value: 0.0762, featureKeys: ['Slot:5'] }]);
  });

  it('do not hold for another drawing or another model', () => {
    expect(confirmedReadingsOf(part({ file_2d_path: 'p/2d/2_drawing_rev_b.pdf' }))).toEqual([]);
    expect(confirmedReadingsOf(part({ file_step_path: 'p/3d/2_part.step' }))).toEqual([]);
    // A part with only a mesh is known by it.
    expect(confirmedReadingsOf(part({ file_step_path: null }))).toEqual([]);
  });

  it('leave out what is not a confirmation: a category that is none, a value that is none', () => {
    const kept = [{ ...confirmation, category: 'price' }, { ...confirmation, value: 0 }, { ...confirmation, featureKeys: 'Slot:5' }, 7, null];
    expect(confirmedReadingsOf(part({ scenario_overrides: { [CONFIRMED_READINGS_KEY]: kept } }))).toEqual([]);
    expect(confirmedReadingsOf(part({ scenario_overrides: null }))).toEqual([]);
  });
});
