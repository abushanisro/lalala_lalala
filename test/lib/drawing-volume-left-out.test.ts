import { describe, expect, it } from 'vitest';

import { drawingVolumeLeftOut } from '@/lib/types/manufacturing';

describe('how far the volume worked out from a drawing may be off', () => {
  it('is the most the unmeasured features could take out together, and that as a share of the volume', () => {
    expect(drawingVolumeLeftOut({ volumeMm3: 1000, unmeasured: [{ feature: 'A bore', upToMm3: 600 }, { feature: 'A pocket', upToMm3: null }, { feature: 'A step', upToMm3: 50 }] }))
      .toEqual({ upToMm3: 650, share: 0.65, features: 2 });
  });

  it('is never more than the volume itself', () => {
    expect(drawingVolumeLeftOut({ volumeMm3: 1000, unmeasured: [{ feature: 'A bore', upToMm3: 900 }, { feature: 'A bore', upToMm3: 900 }] })).toEqual({ upToMm3: 1000, share: 1, features: 2 });
  });

  it('is nothing when no sized feature was left out, or for a part measured before these were kept', () => {
    expect(drawingVolumeLeftOut({ volumeMm3: 1000, unmeasured: [{ feature: 'A other', upToMm3: null }] })).toBeNull();
    expect(drawingVolumeLeftOut({ volumeMm3: 1000, unmeasured: [] })).toBeNull();
    expect(drawingVolumeLeftOut({ volumeMm3: 1000 })).toBeNull();
  });
});
