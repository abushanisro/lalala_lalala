import { describe, expect, it } from 'vitest';

import { isCompleteRouteFamily } from '@/lib/routing/complete-route-family';

describe('isCompleteRouteFamily', () => {
  it.each([
    'plastic_molded',
    'milled',
    'turned',
    'mill_turn',
    'die_cast',
    'sand_cast',
    'investment_cast',
    'assembly',
    'part_assembly',
    'hydroforming',
    'roll_forming',
  ])('%s lists complete routes', (family) => {
    expect(isCompleteRouteFamily(family)).toBe(true);
  });
  it.each(['sheet_metal', '', null])('%s does not', (family) => {
    expect(isCompleteRouteFamily(family)).toBe(false);
  });
});
