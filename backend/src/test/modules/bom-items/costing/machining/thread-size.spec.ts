// A thread size states its own nominal diameter, and a unified inch size its own pitch (thread-size.ts). Tapping reads both, so a
// 1/4-20 thread is tapped as a 6.35 mm thread of 1.27 mm pitch. Every expected time is worked out by hand from the Rigid Tapping
// calculator: n = v x 1000 / (pi x D); time = 2 x (depth + 4 mm) / (pitch x n) a thread, rounded up to whole seconds.
import { workbookFixture } from './workbook-fixture';
import { specAsCalculators } from '../../../../../modules/bom-items/costing/machining/calculators/machining-calculator-spec';
import { computeTapCycle } from '../../../../../modules/bom-items/costing/machining/process/cost-machining-engine';
import { nominalThreadDiameterMm, unifiedThreadSize } from '../../../../../modules/bom-items/costing/machining/thread-size';

describe('what a thread size says of itself', () => {
  it.each([
    ['M8', 8], ['M8x1.25', 8], ['m2.5', 2.5],
    // a fraction of an inch x 25.4
    ['1/4-20', 6.35], ['3/8-16', 9.525], ['1/2-13', 12.7], ['1/4-20 UNC', 6.35], ['1/4-28 unf-2b', 6.35],
    // a number size: 0.060 + 0.013 x N inches (ASME B1.1): #8 is 0.164 in, #10 is 0.190 in
    ['#8-32', 4.166], ['#10-24', 4.826], ['#0-80', 1.524],
  ])('%s is %f mm across', (size, mm) => {
    expect(nominalThreadDiameterMm(size)).toBe(mm);
  });

  it.each(['', 'UNC 1/4', '1/4', '1/0-20', '0/4-20', 'G1/4', 'size not given'])('"%s" is not a size it reads', (size) => {
    expect(nominalThreadDiameterMm(size)).toBeNull();
    expect(unifiedThreadSize(size)).toBeNull();
  });

  it('a unified size states its pitch: 25.4 mm over its threads per inch', () => {
    expect(unifiedThreadSize('1/4-20')).toEqual({ diameterText: '1/4 in', diameterMm: 6.35, threadsPerInch: 20, pitchMm: 1.27 });
    expect(unifiedThreadSize('#8-32')).toEqual({ diameterText: '#8 (0.164 in)', diameterMm: 4.166, threadsPerInch: 32, pitchMm: 0.794 });
    expect(unifiedThreadSize('3/8-16 UNC-2B')).toMatchObject({ diameterMm: 9.525, threadsPerInch: 16, pitchMm: 1.588 });
    // a metric size is not a unified one
    expect(unifiedThreadSize('M8')).toBeNull();
    expect(unifiedThreadSize('M8x1.25')).toBeNull();
  });
});

describe('tapping a unified inch thread', () => {
  const workbook = workbookFixture();
  const calculators = specAsCalculators();
  const MILL = { 'Max Spindle Speed': { value: 8000, source: 'test mill' } };
  const step = (cycle: ReturnType<typeof computeTapCycle>, field: string) => cycle.trace.find((st) => st.fieldName === field);

  it('1/4-20 in mild steel, 12 mm deep: a 6.35 mm thread of 1.27 mm pitch, 3 s a thread', () => {
    // Mild steels, tapping: 11 to 12 m/min, at Range Position 0.3 = 11.3 m/min. n = 11 300 / (pi x 6.35) = 566.44 rpm.
    // 2 x (12 + 4) / (1.27 x 566.44) = 0.044483 min = 2.67 s -> 3 s a thread; three threads 9 s.
    const tapped = computeTapCycle({ size: '1/4-20', count: 3, depthMm: 12 }, 'mild_steel', workbook, calculators, MILL);
    expect(tapped.missing).toEqual([]);
    expect(step(tapped, 'Thread Diameter')).toMatchObject({ value: 6.35 });
    expect(step(tapped, 'Thread Diameter')?.source).toBe('Thread size 1/4-20: 1/4 in x 25.4');
    expect(step(tapped, 'Thread Pitch')).toMatchObject({ value: 1.27 });
    expect(step(tapped, 'Thread Pitch')?.source).toBe('Thread size 1/4-20: 20 threads per inch (25.4 / 20 mm)');
    expect(step(tapped, 'Spindle Speed')?.value).toBeCloseTo(566.44, 2);
    expect(tapped.sec).toBe(9);
  });

  it('#8-32 in aluminium with no depth on file: the engagement rule on its 4.166 mm, 2 s a thread', () => {
    // Engagement 2 x D in aluminium = 8.332 mm. Aluminium alloys, tapping: 14 to 18 m/min -> 15.2 m/min. n = 15 200 / (pi x 4.166) = 1161.38 rpm.
    // 2 x (8.332 + 4) / (0.794 x 1161.38) = 0.026746 min = 1.60 s -> 2 s a thread; two threads 4 s.
    const tapped = computeTapCycle({ size: '#8-32', count: 2 }, 'aluminum', workbook, calculators, MILL);
    expect(tapped.missing).toEqual([]);
    expect(step(tapped, 'Thread Diameter')).toMatchObject({ value: 4.166 });
    expect(step(tapped, 'Thread Pitch')).toMatchObject({ value: 0.794 });
    expect(step(tapped, 'Thread Depth')).toMatchObject({ value: 8.332 });
    expect(tapped.sec).toBe(4);
  });

  it('a pitch the part itself states is used before the size\'s own', () => {
    const tapped = computeTapCycle({ size: '1/4-20', count: 1, depthMm: 12, pitchMm: 1.25 }, 'mild_steel', workbook, calculators, MILL);
    expect(step(tapped, 'Thread Pitch')).toMatchObject({ value: 1.25, source: 'CAD/drawing: thread pitch' });
  });

  it('a metric thread is tapped as before: M8 at its ISO 261 coarse pitch', () => {
    const tapped = computeTapCycle({ size: 'M8', count: 1, depthMm: 12 }, 'mild_steel', workbook, calculators, MILL);
    expect(step(tapped, 'Thread Diameter')).toMatchObject({ value: 8, source: 'Thread size M8' });
    expect(step(tapped, 'Thread Pitch')).toMatchObject({ value: 1.25, source: 'ISO 261 coarse pitch of M8' });
    // n = 11 300 / (pi x 8) = 449.61 rpm; 2 x 16 / (1.25 x 449.61) = 0.056938 min = 3.42 s -> 4 s.
    expect(tapped.sec).toBe(4);
  });

  it('a size that is neither is named, not guessed', () => {
    const tapped = computeTapCycle({ size: 'UNC 1/4', count: 1, depthMm: 12 }, 'mild_steel', workbook, calculators, MILL);
    expect(tapped.sec).toBeNull();
    expect(tapped.missing).toEqual(['a thread size that can be read: metric (M8, M8x1.25) or unified inch (1/4-20, #8-32); got "UNC 1/4"']);
    // an off-series metric size with no pitch stays its own named gap
    expect(computeTapCycle({ size: 'M13', count: 1, depthMm: 12 }, 'mild_steel', workbook, calculators, MILL).missing)
      .toEqual(['a thread pitch (M13 is off the ISO 261 coarse series and none was given)']);
  });
});
