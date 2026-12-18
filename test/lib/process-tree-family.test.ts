import { describe, expect, it } from 'vitest';

import {
  isMachiningTreeFamily,
  showsCatalogOperations,
} from '@/lib/features/process-tree-family';

describe('process tree family rules', () => {
  it.each(['sheet_metal', 'plastic_molded', 'sand_cast'])(
    '%s shows catalog operations and is not machining',
    (family) => {
      expect(showsCatalogOperations(family)).toBe(true);
      expect(isMachiningTreeFamily(family)).toBe(false);
    },
  );
  it.each(['milled', 'turned', 'mill_turn', 'die_cast'])(
    '%s is a machining-tree family',
    (family) => {
      expect(isMachiningTreeFamily(family)).toBe(true);
      expect(showsCatalogOperations(family)).toBe(false);
    },
  );
  it('no family is neither', () => {
    expect(isMachiningTreeFamily('')).toBe(false);
    expect(showsCatalogOperations('')).toBe(false);
  });
});
