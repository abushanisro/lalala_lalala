import { broachLengthRangeMm, broachWidthRangeMm, isClosedKeyway, splitKeywayOccurrences } from '../../../../../../modules/bom-items/costing/machining/operation/keyway-routing';

// Pure function, zero DB dependency — no mocking needed or used, per this
// project's standing rule against mocked-database spec files.
//
// Root-caused 2026-09-17: cnc_feature_recognizer.py already detects "keyway"
// as its own real, distinct feature type, but it was being deliberately
// collapsed into generic "slot" output because operation-sequencer.ts had no
// dedicated keyway case. That collapse is now removed on the CAD side
// (geo_v44); this module pulls real keyway occurrences out of what reaches
// buildOperationSequence entirely, so they are costed by a dedicated Keyway
// Broaching line instead of falling into the sequencer's generic
// volume-based default-case costing (the wrong physics for a broached slot).

function keywayFeature(occurrences: Array<{ length_mm?: number | null; width_mm?: number | null; depth_mm?: number | null }>) {
  return { feature_type: 'Keyway', variant: 'default', occurrences };
}

describe('splitKeywayOccurrences', () => {
  it('returns everything unfiltered, with no candidates, for an empty or missing feature list', () => {
    expect(splitKeywayOccurrences(null)).toEqual({ filteredFeatures: [], keywayCandidates: [] });
    expect(splitKeywayOccurrences(undefined)).toEqual({ filteredFeatures: [], keywayCandidates: [] });
    expect(splitKeywayOccurrences([])).toEqual({ filteredFeatures: [], keywayCandidates: [] });
  });

  it('leaves non-keyway features (pocket, slot, through_hole) completely untouched', () => {
    const pocket = { feature_type: 'PocketV2', variant: 'default', occurrences: [{ depth_mm: 5 }] };
    const slot = { feature_type: 'Slot', variant: 'straight', occurrences: [{ depth_mm: 3, width_mm: 6, length_mm: 25 }] };
    const result = splitKeywayOccurrences([pocket, slot]);
    expect(result.filteredFeatures).toEqual([pocket, slot]);
    expect(result.keywayCandidates).toEqual([]);
  });

  it('pulls a real keyway feature out entirely and produces one candidate', () => {
    const feature = keywayFeature([{ length_mm: 40, width_mm: 6, depth_mm: 4 }]);
    const result = splitKeywayOccurrences([feature]);
    expect(result.keywayCandidates).toEqual([{ lengthMm: 40, widthMm: 6, depthMm: 4, count: 1 }]);
    expect(result.filteredFeatures).toEqual([]);
  });

  it('groups multiple identical-dimension keyway occurrences into one candidate with count > 1', () => {
    const feature = keywayFeature([
      { length_mm: 40, width_mm: 6, depth_mm: 4 },
      { length_mm: 40, width_mm: 6, depth_mm: 4 },
    ]);
    const result = splitKeywayOccurrences([feature]);
    expect(result.keywayCandidates).toEqual([{ lengthMm: 40, widthMm: 6, depthMm: 4, count: 2 }]);
  });

  it('names the occurrences it broaches, so the part\'s CAM programs are told another machine makes them', () => {
    const open = { length_mm: 40, width_mm: 6, depth_mm: 4 };
    const result = splitKeywayOccurrences([{ id: 'Keyway-default', ...keywayFeature([open, { length_mm: 40, width_mm: 6, depth_mm: null }, open]) }]);
    // the first and the third are broached; the second, with no depth, stays for the mill
    expect(result.keywayCandidates).toEqual([{
      lengthMm: 40, widthMm: 6, depthMm: 4, count: 2,
      occurrences: [{ featureId: 'Keyway-default', occurrenceIndex: 0 }, { featureId: 'Keyway-default', occurrenceIndex: 2 }],
    }]);
  });

  it('keeps distinct-dimension keyway occurrences as separate candidates', () => {
    const feature = keywayFeature([
      { length_mm: 40, width_mm: 6, depth_mm: 4 },
      { length_mm: 60, width_mm: 8, depth_mm: 5 },
    ]);
    const result = splitKeywayOccurrences([feature]);
    expect(result.keywayCandidates).toEqual([
      { lengthMm: 40, widthMm: 6, depthMm: 4, count: 1 },
      { lengthMm: 60, widthMm: 8, depthMm: 5, count: 1 },
    ]);
  });

  it('keeps an occurrence with real dims missing (e.g. a stale pre-geo_v44 cache) as a generic feature instead of silently dropping it', () => {
    const feature = keywayFeature([{ width_mm: 6, depth_mm: 4 }]); // no length_mm
    const result = splitKeywayOccurrences([feature]);
    expect(result.keywayCandidates).toEqual([]);
    expect(result.filteredFeatures).toEqual([{ feature_type: 'Keyway', variant: 'default', occurrences: [{ width_mm: 6, depth_mm: 4 }] }]);
  });

  it('splits a feature with BOTH resolvable and unresolvable occurrences correctly', () => {
    const feature = keywayFeature([
      { length_mm: 40, width_mm: 6, depth_mm: 4 },
      { width_mm: 6, depth_mm: 4 }, // missing length_mm
    ]);
    const result = splitKeywayOccurrences([feature]);
    expect(result.keywayCandidates).toEqual([{ lengthMm: 40, widthMm: 6, depthMm: 4, count: 1 }]);
    expect(result.filteredFeatures).toEqual([
      { feature_type: 'Keyway', variant: 'default', occurrences: [{ width_mm: 6, depth_mm: 4 }] },
    ]);
  });

  it('handles multiple independent features in one pass, preserving unrelated ones', () => {
    const keyway = keywayFeature([{ length_mm: 40, width_mm: 6, depth_mm: 4 }]);
    const pocket = { feature_type: 'PocketV2', variant: 'default', occurrences: [{ depth_mm: 5 }] };
    const secondKeyway = keywayFeature([{ length_mm: 20, width_mm: 4, depth_mm: 3 }]);
    const result = splitKeywayOccurrences([keyway, pocket, secondKeyway]);
    expect(result.filteredFeatures).toEqual([pocket]);
    expect(result.keywayCandidates).toEqual([
      { lengthMm: 40, widthMm: 6, depthMm: 4, count: 1 },
      { lengthMm: 20, widthMm: 4, depthMm: 3, count: 1 },
    ]);
  });

  it('matches only the exact reference feature type "Keyway" — no case-folding of off-vocabulary strings', () => {
    const offVocabulary = { feature_type: 'KEYWAY', occurrences: [{ length_mm: 20, width_mm: 4, depth_mm: 3 }] };
    const result = splitKeywayOccurrences([offVocabulary]);
    expect(result.keywayCandidates).toEqual([]);
    expect(result.filteredFeatures).toEqual([offVocabulary]);
  });
});

describe('a keyway no broach in the reference cuts is milled', () => {
  // Cannula Holder bottom: a 0.804 mm wide x 34 mm groove; the narrowest reference broach is 1.61 mm.
  const range = broachWidthRangeMm({ pullRows: [{ 'Keyway Width (mm)': 1.61 }, { 'Keyway Width (mm)': 2.41 }], shimRows: [{ 'Keyway Width (mm)': 25.4 }] });
  const feature = (width_mm: number) => ({ feature_type: 'Keyway', variant: 'default', occurrences: [{ length_mm: 34, width_mm, depth_mm: 0.675 }] });

  it('reads the width range from both broach tables', () => {
    expect(range).toEqual({ min: 1.61, max: 25.4 });
    expect(broachWidthRangeMm({ pullRows: [], shimRows: [] })).toBeNull();
  });
  it('keeps a keyway narrower than every broach as a milled feature', () => {
    const r = splitKeywayOccurrences([feature(0.804)], range);
    expect(r.keywayCandidates).toEqual([]);
    expect(r.filteredFeatures).toHaveLength(1);
  });
  it('still broaches a keyway inside the range', () => {
    const r = splitKeywayOccurrences([feature(6)], range);
    expect(r.keywayCandidates).toEqual([{ lengthMm: 34, widthMm: 6, depthMm: 0.675, count: 1 }]);
    expect(r.filteredFeatures).toEqual([]);
  });
});

describe('a keyway closed at an end is milled: a broach has to pass straight through', () => {
  const range = { min: 1.61, max: 25.4 };
  // Cannula Holder Left: a 5 x 15 mm recess 1 mm deep, walled all round (walled_fraction 1), on a milled part.
  const keyway = (walled_fraction?: number) => ({ feature_type: 'Keyway', variant: 'default', occurrences: [{ length_mm: 15, width_mm: 5, depth_mm: 1, ...(walled_fraction != null ? { walled_fraction } : {}) }] });

  it('open at both ends, only the two long sides are walled: 2L / (2L + 2W)', () => {
    expect(isClosedKeyway(15, 5, 0.75)).toBe(false);      // both ends open
    expect(isClosedKeyway(15, 5, 0.76)).toBe(false);      // within the measuring slack
    expect(isClosedKeyway(15, 5, 0.875)).toBe(true);      // one end closed: (2L + W) / (2L + 2W)
    expect(isClosedKeyway(15, 5, 1)).toBe(true);          // walled all round
    expect(isClosedKeyway(100, 4, 0.97)).toBe(false);     // a long open keyway is nearly all wall, and still open
    expect(isClosedKeyway(100, 4, 1)).toBe(true);
  });

  it('a closed keyway inside the broach width range stays a milled feature', () => {
    const r = splitKeywayOccurrences([keyway(1)], range);
    expect(r.keywayCandidates).toEqual([]);
    expect(r.filteredFeatures).toEqual([keyway(1)]);
  });

  it('an open keyway of the same size is broached', () => {
    const r = splitKeywayOccurrences([keyway(0.75)], range);
    expect(r.keywayCandidates).toEqual([{ lengthMm: 15, widthMm: 5, depthMm: 1, count: 1 }]);
    expect(r.filteredFeatures).toEqual([]);
  });

  it('an analysis with no wall measurement keeps the routing it had', () => {
    expect(isClosedKeyway(15, 5, undefined)).toBe(false);
    expect(splitKeywayOccurrences([keyway()], range).keywayCandidates).toHaveLength(1);
  });

  it('a part with one closed and one open keyway mills the first and broaches the second', () => {
    const both = { feature_type: 'Keyway', variant: 'default', occurrences: [
      { length_mm: 15, width_mm: 5, depth_mm: 1, walled_fraction: 1 },
      { length_mm: 20, width_mm: 6, depth_mm: 3, walled_fraction: 0.77 },
    ] };
    const r = splitKeywayOccurrences([both], range);
    expect(r.keywayCandidates).toEqual([{ lengthMm: 20, widthMm: 6, depthMm: 3, count: 1 }]);
    expect(r.filteredFeatures).toEqual([{ ...both, occurrences: [both.occurrences[0]] }]);
  });
});

describe('a keyway longer or shorter than any broach of its width is milled', () => {
  // The reference rows: a 1.61 mm broach cuts 9.5-31.8 mm; the longest broach of any width in the tables is 304.8 mm.
  const ref = {
    pullRows: [
      { 'Keyway Width (mm)': 1.61, 'Min Keyway Length (mm)': 9.5, 'Max Keyway Length (mm)': 31.8 },
      { 'Keyway Width (mm)': 1.61, 'Min Keyway Length (mm)': 12, 'Max Keyway Length (mm)': 40 },
      { 'Keyway Width (mm)': 25.45, 'Min Keyway Length (mm)': 50, 'Max Keyway Length (mm)': 304.8 },
    ],
    shimRows: [] as any[],
  };
  const range = broachWidthRangeMm(ref);
  const lengths = (width: number) => broachLengthRangeMm(ref, width);
  const groove = (length_mm: number, width_mm = 1.753, walled_fraction: number | null = 0.995) => ({ feature_type: 'Keyway', variant: 'default', occurrences: [{ length_mm, width_mm, depth_mm: 4.351, ...(walled_fraction != null ? { walled_fraction } : {}) }] });

  it('reads the lengths of the broach nearest the width, over every row of it', () => {
    expect(broachLengthRangeMm(ref, 1.753)).toEqual({ min: 9.5, max: 40 });
    expect(broachLengthRangeMm(ref, 24)).toEqual({ min: 50, max: 304.8 });
    expect(broachLengthRangeMm({ pullRows: [], shimRows: [] }, 5)).toBeNull();
  });
  it('mills a 328 mm x 1.75 mm groove: no broach is that long, so it is not left unpriced', () => {
    const r = splitKeywayOccurrences([groove(328.262)], range, lengths);
    expect(r.keywayCandidates).toEqual([]);
    expect(r.filteredFeatures).toHaveLength(1);
  });
  it('mills one shorter than the shortest broach', () => {
    expect(splitKeywayOccurrences([groove(5)], range, lengths).keywayCandidates).toEqual([]);
  });
  it('still broaches one a broach of its width cuts, and keeps the old behaviour when no length is given', () => {
    expect(splitKeywayOccurrences([groove(20, 1.753, null)], range, lengths).keywayCandidates).toEqual([{ lengthMm: 20, widthMm: 1.753, depthMm: 4.351, count: 1 }]);
    expect(splitKeywayOccurrences([groove(328.262)], range).keywayCandidates).toHaveLength(1);
  });
});
