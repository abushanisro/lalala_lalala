import { describe, expect, it } from 'vitest';

import {
  specIsThreadSize,
  tappedHolesOfThread,
  threadInModelText,
} from '@/lib/features/drawing-thread-callouts';

describe('a thread called out on the drawing finds its holes in the model', () => {
  it('a size matches the spec that starts with it and goes on with the pitch', () => {
    expect(specIsThreadSize('M10×1.5', 'M10')).toBe(true);
    expect(specIsThreadSize('M2.5×0.45', 'M2.5')).toBe(true);
    expect(specIsThreadSize('m10 x 1.5', 'M10')).toBe(true);
    expect(specIsThreadSize('M10', 'M10')).toBe(true);
    expect(specIsThreadSize('1/4-20', '1/4-20')).toBe(true);
  });

  it('a size is not a longer size that starts alike', () => {
    expect(specIsThreadSize('M2.5×0.45', 'M2')).toBe(false);
    expect(specIsThreadSize('M10×1.5', 'M1')).toBe(false);
    expect(specIsThreadSize('M12×1.75', 'M10')).toBe(false);
    expect(specIsThreadSize(null, 'M10')).toBe(false);
    expect(specIsThreadSize('M10×1.5', '')).toBe(false);
  });

  const features = [
    {
      id: 'SimpleHole-threaded_d2.0_c2',
      occurrences: [
        { tapped: true, spec: 'M2.5×0.45' },
        { tapped: true, spec: 'M2.5×0.45' },
      ],
    },
    {
      id: 'SimpleHole-threaded_d8.5_c1',
      occurrences: [{ tapped: true, spec: 'M10×1.5' }],
    },
    { id: 'SimpleHole-blind_d16.0_c1', occurrences: [{ tapped: false, spec: null }] },
    {
      id: 'SimpleHole-through_d8.5_c1',
      occurrences: [{ tapped: false, spec: 'M10×1.5' }],
    },
  ];

  it('each tapped hole of the thread, one by one', () => {
    expect(tappedHolesOfThread(features, 'M2.5')).toEqual([
      { featureId: 'SimpleHole-threaded_d2.0_c2', occurrenceIndex: 0 },
      { featureId: 'SimpleHole-threaded_d2.0_c2', occurrenceIndex: 1 },
    ]);
    expect(tappedHolesOfThread(features, 'M10')).toEqual([
      { featureId: 'SimpleHole-threaded_d8.5_c1', occurrenceIndex: 0 },
    ]);
  });

  it('a thread the model has no hole for finds none, and its row says nothing is costed for it', () => {
    expect(tappedHolesOfThread(features, 'M6')).toEqual([]);
    expect(threadInModelText(0)).toBe(
      'No tapped hole of this thread in the 3D model: nothing is costed for it',
    );
    expect(threadInModelText(1)).toBe('1 tapped hole');
    expect(threadInModelText(2)).toBe('2 tapped holes');
  });
});
