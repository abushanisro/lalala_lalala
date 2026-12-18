import { recommendMoldClass } from '../../../../../../modules/bom-items/costing/plastic-molding/process/cost-injection-molding-engine';
import { realPlasticReference } from '../real-plastic-reference';

const REF = realPlasticReference();

describe('recommendMoldClass — real SPI lifeShotRating values (migration 682)', () => {
  it('a >1,000,000-shot lifetime now correctly lands on Class101 (previously would have needed a class that does not exist, or over-bumped)', () => {
    const cls = recommendMoldClass(5_000_000, REF.spiClasses, null, null).moldClass;
    expect(cls).toBe('Class101');
  });

  it('a ~1,000-shot prototype lifetime still correctly lands on Class105 (5,000 >= 1,000) — was borderline-wrong at the old 500 rating', () => {
    const cls = recommendMoldClass(1_000, REF.spiClasses, null, null).moldClass;
    expect(cls).toBe('Class105');
  });

  it('a 4,999-shot lifetime still fits Class105 under the real 5,000 rating (would have needed Class104 under the old, wrong 500 rating)', () => {
    const cls = recommendMoldClass(4_999, REF.spiClasses, null, null).moldClass;
    expect(cls).toBe('Class105');
  });

  it('Class102/103/104 tier boundaries are unchanged from before this fix', () => {
    expect(recommendMoldClass(100_000, REF.spiClasses, null, null).moldClass).toBe(
      'Class104',
    );
    expect(recommendMoldClass(500_000, REF.spiClasses, null, null).moldClass).toBe(
      'Class103',
    );
    expect(recommendMoldClass(1_000_000, REF.spiClasses, null, null).moldClass).toBe(
      'Class102',
    );
  });
});
