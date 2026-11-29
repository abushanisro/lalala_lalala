import { describe, expect, it } from "vitest";

import type { PartFeature, ShownFeatures } from "@/lib/api/cost-studio-turns";
import { highlightLabel } from "@/lib/features/highlight-display";
import { highlightOf, isShown, occurrenceOf, shownFrom, stepped } from "@/lib/workspace/features";

const holes: PartFeature = { id: "f1", kind: "feature", label: "Simple holes Ø6.6 mm", occurrences: [[2], [3], [4], [5]] };
const bends: PartFeature = { id: "f2", kind: "feature", label: "Straight bends R2.0 mm", occurrences: [[7, 8]] };

describe("what the 3D model beside the chat shows", () => {
  it("paints the faces of each occurrence and lets the viewer measure where they are", () => {
    expect(highlightOf(shownFrom(holes))).toEqual({
      id: "shown:Simple holes Ø6.6 mm:4", feature_type: "Shown", label: "Simple holes Ø6.6 mm", centroidFromFaces: true,
      occurrences: [{ centroid: [0, 0, 0], face_ids: [2] }, { centroid: [0, 0, 0], face_ids: [3] }, { centroid: [0, 0, 0], face_ids: [4] }, { centroid: [0, 0, 0], face_ids: [5] }],
    });
  });

  it("shows nothing for nothing: no highlight, no occurrence", () => {
    expect(highlightOf(null)).toBeNull();
    expect(highlightOf({ label: "", faces: [], occurrence: null })).toBeNull();
    expect(occurrenceOf(null)).toBeNull();
  });

  it("is written over the model by its own name, a bend too", () => {
    const written = (feature: PartFeature): string | null => { const highlight = highlightOf(shownFrom(feature)); return highlight ? highlightLabel(highlight) : null; };
    expect(written(holes)).toBe("Simple holes Ø6.6 mm");
    expect(written(bends)).toBe("Straight bends R2.0 mm");
  });

  it("zooms in on one occurrence only when the feature has it", () => {
    const shown: ShownFeatures = { ...shownFrom(holes), occurrence: 1 };
    expect(occurrenceOf(shown)).toBe(1);
    expect(occurrenceOf({ ...shown, occurrence: 4 })).toBeNull();
    expect(occurrenceOf({ ...shown, occurrence: -1 })).toBeNull();
    expect(occurrenceOf({ ...shown, occurrence: 1.5 })).toBeNull();
  });

  it("steps through the occurrences, going round", () => {
    const all = shownFrom(holes);
    expect(stepped(all, 1).occurrence).toBe(0);
    expect(stepped(all, -1).occurrence).toBe(3);
    expect(stepped({ ...all, occurrence: 3 }, 1).occurrence).toBe(0);
    expect(stepped({ ...all, occurrence: 0 }, -1).occurrence).toBe(3);
    expect(stepped({ ...all, occurrence: 1 }, 1).occurrence).toBe(2);
    expect(stepped({ label: "", faces: [], occurrence: null }, 1).occurrence).toBeNull();
  });

  it("knows which feature of the list is the one shown", () => {
    expect(isShown(holes, shownFrom(holes))).toBe(true);
    expect(isShown(holes, { ...shownFrom(holes), occurrence: 2 })).toBe(true);
    expect(isShown(bends, shownFrom(holes))).toBe(false);
    expect(isShown(holes, null)).toBe(false);
    // Several features shown together by the chat are none of the list's.
    expect(isShown(holes, { label: "Simple holes Ø6.6 mm, Flat faces", faces: [...holes.occurrences, [0]], occurrence: null })).toBe(false);
  });
});
