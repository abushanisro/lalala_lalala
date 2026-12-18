import {
  handlingBands,
  handlingTime,
} from '../../../../../modules/bom-items/costing/casting/sand/sand-handling';
import { realSandReference } from './sand-test-data';

const ref = realSandReference();

describe('handlingTime: the band of tblHandlingTimes that takes the weight', () => {
  it.each([
    [0.1, 'none', 1],
    [0.25, 'none', 1],
    [0.26, 'none', 2],
    [1, 'none', 2],
    [2.112, 'none', 10],
    [5, 'none', 10],
    [15, 'none', 30],
    [20, 'none', 45],
    [20.5, 'forklift', 540],
    [300, 'forklift', 540],
    [301, 'forklift', 900],
    [501, 'crane', 1800],
    [5000, 'crane', 2700],
  ])('%f kg: %s, %i s', (kg, equipment, seconds) => {
    expect(handlingTime(ref, kg)).toMatchObject({ equipment, seconds });
  });

  it('reads the bands lightest first, and a weight beyond every band has none', () => {
    const bands = handlingBands(ref);
    expect(bands.map((b) => b.maxKg)).toEqual(
      [...bands.map((b) => b.maxKg)].sort((a, b) => a - b),
    );
    expect(handlingTime(ref, 1e9)).toBeNull();
  });
});
