import {
  isFamilyOffered,
  isProcessGroupOffered,
  offeredCostedProcessGroups,
  parseOfferedProcessGroups,
} from './offered-process-groups';
import { costedProcessGroups } from './part-family-process-group';

const machiningAndForging = parseOfferedProcessGroups('Machining, Forging');

describe('the process groups a deployment costs (PROCESS_GROUPS)', () => {
  it('is every group with a cost model when the setting is unset or blank', () => {
    for (const raw of [undefined, '', ' , ']) {
      const all = parseOfferedProcessGroups(raw);
      expect(all).toBeNull();
      expect(isFamilyOffered('sheet_metal', all)).toBe(true);
      expect(isProcessGroupOffered('Casting', all)).toBe(true);
      expect(offeredCostedProcessGroups(all)).toEqual(costedProcessGroups());
    }
  });

  it('offers the families of the named groups only: the three machining families and forging', () => {
    for (const family of ['milled', 'turned', 'mill_turn', 'forged'])
      expect(isFamilyOffered(family, machiningAndForging)).toBe(true);
    for (const family of [
      'sheet_metal',
      'plastic_molded',
      'die_cast',
      'sand_cast',
      'investment_cast',
      'assembly',
      'part_assembly',
      'two_model',
      'additive',
      'pcb',
      'unknown',
      '',
    ]) {
      expect(isFamilyOffered(family, machiningAndForging)).toBe(false);
    }
  });

  it('offers a Process when every family it is costed as is offered: Stock and Multi-Spindle Machining come with Machining', () => {
    expect(offeredCostedProcessGroups(machiningAndForging)).toEqual([
      'Forging',
      'Machining',
      'Multi-Spindle Machining',
      'Stock Machining',
    ]);
    for (const group of [
      '2-Model Machining',
      'Casting',
      'Sheet Metal',
      'Sheet Metal - Hydroforming',
      'Assembly',
      'Plastic Molding',
      'Sheet Plastic',
      'Not a process',
    ]) {
      expect(isProcessGroupOffered(group, machiningAndForging)).toBe(false);
    }
  });

  it('does not offer the generic Casting on one casting process alone: it would be quoted on the cheapest of all three', () => {
    expect(
      isProcessGroupOffered('Casting', parseOfferedProcessGroups('Die Casting')),
    ).toBe(false);
    expect(
      isProcessGroupOffered('Die Casting', parseOfferedProcessGroups('Die Casting')),
    ).toBe(true);
    expect(
      isProcessGroupOffered(
        'Casting',
        parseOfferedProcessGroups('Die Casting,Sand Casting,Casting Investment'),
      ),
    ).toBe(true);
  });

  it("ignores a name that is no part family's group: it scopes the Master Data pages only", () => {
    const withSecondary = parseOfferedProcessGroups(
      'Machining,Forging,Heat Treatment,Surface Treatment',
    );
    expect(offeredCostedProcessGroups(withSecondary)).toEqual([
      'Forging',
      'Machining',
      'Multi-Spindle Machining',
      'Stock Machining',
    ]);
  });
});
