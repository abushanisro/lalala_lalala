import { splitWireEdmOccurrences, isRealHeatTreatmentCallout, tooDeepToMill } from '../../../../../../modules/bom-items/costing/machining/operation/wire-edm-routing';

// Pure functions, zero DB dependency — no mocking needed or used, per this
// project's standing rule against mocked-database spec files.
//
// Root-caused 2026-09-18: "Wire EDM" is a real, staged machine category
// (migrations 737/738/753, 6 real machines) with real material cutting
// physics (tblWireEDMing) but had ZERO cost engine. Real, disclosed trigger:
// the same heat-treat-callout signal Jig Grind already uses (a hardened
// slot cannot be conventionally milled any more than a hardened bore can be
// conventionally bored).

function slotFeature(occurrences: Array<{ length_mm?: number | null }>) {
  return { feature_type: 'Slot', variant: 'straight', occurrences };
}

describe('isRealHeatTreatmentCallout', () => {
  it.each([null, undefined, '', 'None', 'none', 'N/A', 'as required', 'Not Required', 'No'])(
    'treats %p as no real callout',
    (v) => {
      expect(isRealHeatTreatmentCallout(v as any)).toBe(false);
    },
  );

  it.each(['Harden and temper to Rc 58-62', 'Case harden 0.5mm deep', 'Anneal'])(
    'treats %p as a real callout',
    (v) => {
      expect(isRealHeatTreatmentCallout(v)).toBe(true);
    },
  );
});

describe('splitWireEdmOccurrences', () => {
  it('returns everything unfiltered, with no candidates, for an empty or missing feature list', () => {
    expect(splitWireEdmOccurrences(null, 'Harden to Rc60')).toEqual({ filteredFeatures: [], wireEdmCandidates: [], tooDeep: 0 });
    expect(splitWireEdmOccurrences(undefined, 'Harden to Rc60')).toEqual({ filteredFeatures: [], wireEdmCandidates: [], tooDeep: 0 });
    expect(splitWireEdmOccurrences([], 'Harden to Rc60')).toEqual({ filteredFeatures: [], wireEdmCandidates: [], tooDeep: 0 });
  });

  it('leaves every slot completely untouched when there is no real heat-treat callout', () => {
    const feature = slotFeature([{ length_mm: 40 }]);
    const result = splitWireEdmOccurrences([feature], 'None');
    expect(result.filteredFeatures).toEqual([feature]);
    expect(result.wireEdmCandidates).toEqual([]);
  });

  it('leaves non-slot features (pocket, keyway, through_hole) completely untouched even with a real callout', () => {
    const pocket = { feature_type: 'PocketV2', variant: 'default', occurrences: [{ length_mm: 40 }] };
    const keyway = { feature_type: 'Keyway', variant: 'default', occurrences: [{ length_mm: 40, width_mm: 6, depth_mm: 4 }] };
    const result = splitWireEdmOccurrences([pocket, keyway], 'Harden to Rc60');
    expect(result.filteredFeatures).toEqual([pocket, keyway]);
    expect(result.wireEdmCandidates).toEqual([]);
  });

  it('pulls a real slot out entirely and produces one candidate when a real heat-treat callout is present', () => {
    const feature = slotFeature([{ length_mm: 40 }]);
    const result = splitWireEdmOccurrences([feature], 'Harden to Rc60');
    expect(result.wireEdmCandidates).toEqual([{ lengthMm: 40, count: 1 }]);
    expect(result.filteredFeatures).toEqual([]);
  });

  it('groups multiple identical-length slot occurrences into one candidate with count > 1', () => {
    const feature = slotFeature([{ length_mm: 40 }, { length_mm: 40 }]);
    const result = splitWireEdmOccurrences([feature], 'Harden to Rc60');
    expect(result.wireEdmCandidates).toEqual([{ lengthMm: 40, count: 2 }]);
  });

  it('keeps an occurrence with a missing or zero length_mm as a generic slot instead of silently dropping it', () => {
    const feature = slotFeature([{ length_mm: null }, { length_mm: 0 }]);
    const result = splitWireEdmOccurrences([feature], 'Harden to Rc60');
    expect(result.wireEdmCandidates).toEqual([]);
    expect(result.filteredFeatures).toEqual([{ feature_type: 'Slot', variant: 'straight', occurrences: [{ length_mm: null }, { length_mm: 0 }] }]);
  });

  it('splits a feature with BOTH resolvable and unresolvable occurrences correctly', () => {
    const feature = slotFeature([{ length_mm: 40 }, { length_mm: null }]);
    const result = splitWireEdmOccurrences([feature], 'Harden to Rc60');
    expect(result.wireEdmCandidates).toEqual([{ lengthMm: 40, count: 1 }]);
    expect(result.filteredFeatures).toEqual([{ feature_type: 'Slot', variant: 'straight', occurrences: [{ length_mm: null }] }]);
  });
});

describe('a slot through the wall that is too deep for its width to mill easily is cut by wire EDM', () => {
  // The reference variables: easyL2DRatio 3, toolHolderClearance 1 mm.
  const reach = { easyL2DRatio: 3, toolHolderClearanceMm: 1 };
  const slot = (occurrences: Record<string, unknown>[]) => ({ feature_type: 'Slot', variant: 'radial', occurrences });

  it('decides by (depth + holder clearance) / width against the easy reach', () => {
    // A 0.8 mm slit through an 8 mm wall: 9 / 0.8 = 11.25 > 3.
    expect(tooDeepToMill({ width_mm: 0.8, depth_mm: 8, through_wall: true }, reach)).toBe(true);
    // A 2.8 mm slot through it: 9 / 2.8 = 3.21 > 3.
    expect(tooDeepToMill({ width_mm: 2.8, depth_mm: 8, through_wall: true }, reach)).toBe(true);
    // A 3 mm slot 1.9 mm deep: 2.9 / 3 < 3, and one exactly at the easy reach (2 mm wide, 5 mm deep: 6 / 2 = 3): milled.
    expect(tooDeepToMill({ width_mm: 3, depth_mm: 1.9, through_wall: true }, reach)).toBe(false);
    expect(tooDeepToMill({ width_mm: 2, depth_mm: 5, through_wall: true }, reach)).toBe(false);
    // Not through the wall (the wire cannot pass), size not known, or no rule: milled.
    expect(tooDeepToMill({ width_mm: 0.8, depth_mm: 8, through_wall: false }, reach)).toBe(false);
    expect(tooDeepToMill({ width_mm: 0.8, through_wall: true }, reach)).toBe(false);
    expect(tooDeepToMill({ width_mm: 0.8, depth_mm: 8, through_wall: true }, null)).toBe(false);
  });

  it('mills a cut that gives onto a bore: its width is how far the cutter cuts out from the step, not what the cutter must fit', () => {
    // A gap between the lugs of a ring, 2.8 mm out to the bore through an 8 mm step, and a lug cut back 1 mm: the cutter stands in the bore.
    expect(tooDeepToMill({ width_mm: 2.8, depth_mm: 8, through_wall: true, open_to_bore: true }, reach)).toBe(false);
    expect(tooDeepToMill({ width_mm: 1, depth_mm: 8, through_wall: true, open_to_bore: true }, reach)).toBe(false);
    // The slit beside them lies between two walls 0.8 mm apart: wire EDM, as before.
    expect(tooDeepToMill({ width_mm: 0.8, depth_mm: 8, through_wall: true, open_to_bore: false }, reach)).toBe(true);
  });

  it('without a heat-treat callout, only those slots go to wire EDM; the rest of the feature stays milled', () => {
    const narrow = { width_mm: 0.8, depth_mm: 8, through_wall: true, length_mm: 26.4 };
    const shallow = { width_mm: 3, depth_mm: 1.9, through_wall: true, length_mm: 14.1 };
    const result = splitWireEdmOccurrences([slot([narrow, narrow, shallow])], 'None', reach);
    expect(result.tooDeep).toBe(2);
    expect(result.wireEdmCandidates).toEqual([{ lengthMm: 26.4, widthMm: 0.8, thicknessMm: 8, count: 2 }]);
    expect(result.filteredFeatures).toEqual([slot([shallow])]);
  });

  it('a heat-treat callout still sends every slot, and counts none as too deep', () => {
    const shallow = { width_mm: 3, depth_mm: 1.9, through_wall: true, length_mm: 14.1 };
    const result = splitWireEdmOccurrences([slot([shallow])], 'Harden to Rc60', reach);
    expect(result).toMatchObject({ tooDeep: 0, wireEdmCandidates: [{ lengthMm: 14.1, count: 1 }], filteredFeatures: [] });
  });
});

describe('the slots a wire EDM cut is of', () => {
  it('are kept as feature occurrences, so the Wire EDM step lights them', () => {
    const reach = { easyL2DRatio: 3, toolHolderClearanceMm: 1 };
    const narrow = { width_mm: 0.8, depth_mm: 8, through_wall: true, length_mm: 26.4 };
    const shallow = { width_mm: 3, depth_mm: 1.9, through_wall: true, length_mm: 14.1 };
    const result = splitWireEdmOccurrences([{ id: 'Slot-radial_c3', feature_type: 'Slot', variant: 'radial', occurrences: [shallow, narrow, narrow] }], 'None', reach);
    expect(result.wireEdmCandidates).toEqual([{
      lengthMm: 26.4, widthMm: 0.8, thicknessMm: 8, count: 2,
      occurrences: [{ featureId: 'Slot-radial_c3', occurrenceIndex: 1 }, { featureId: 'Slot-radial_c3', occurrenceIndex: 2 }],
    }]);
  });
});

describe('a wire EDM candidate carries what the cut is timed by', () => {
  it('keeps the slot width, the wall it goes through and whether it is closed, grouping only slots alike in all of them', () => {
    const slot = (depth: number, opening: string) => ({ length_mm: 40, width_mm: 0.4, depth_mm: depth, opening, through_wall: true });
    const { wireEdmCandidates } = splitWireEdmOccurrences(
      [{ feature_type: 'Slot', variant: 'straight', id: 's', occurrences: [slot(20, 'closed'), slot(20, 'closed'), slot(30, 'open')] }] as any,
      'Harden to Rc60',
    );
    expect(wireEdmCandidates.map((c) => [c.lengthMm, c.widthMm, c.thicknessMm, c.opening, c.count])).toEqual([
      [40, 0.4, 20, 'closed', 2],
      [40, 0.4, 30, 'open', 1],
    ]);
  });
});
