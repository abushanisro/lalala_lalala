import { describe, expect, it } from "vitest";

import type { PartFeature, ShownFeatures } from "@/lib/api/cost-studio-turns";
import { highlightLabel } from "@/lib/features/highlight-display";
import { aboutOf, aboutWords, highlightOf, isShown, occurrenceOf, pickedFeature, shownFrom, stepped } from "@/lib/workspace/features";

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
    expect(highlightOf({ label: "", faces: [], occurrence: null, ids: [] })).toBeNull();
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
    expect(stepped({ label: "", faces: [], occurrence: null, ids: [] }, 1).occurrence).toBeNull();
  });

  it("knows which feature of the list is the one shown", () => {
    expect(isShown(holes, shownFrom(holes))).toBe(true);
    expect(isShown(holes, { ...shownFrom(holes), occurrence: 2 })).toBe(true);
    expect(isShown(bends, shownFrom(holes))).toBe(false);
    expect(isShown(holes, null)).toBe(false);
    // Several features shown together by the chat are none of the list's.
    expect(isShown(holes, { label: "Simple holes Ø6.6 mm, Flat faces", faces: [...holes.occurrences, [0]], occurrence: null, ids: ["f1", "s:plane"] })).toBe(false);
  });

  it("is what the next message is about: its ids and the occurrence zoomed in on, and in words for the chip", () => {
    expect(aboutOf(shownFrom(holes))).toEqual({ ids: ["f1"], occurrence: null, label: "Simple holes Ø6.6 mm" });
    expect(aboutOf({ ...shownFrom(holes), occurrence: 1 })).toEqual({ ids: ["f1"], occurrence: 1, label: "Simple holes Ø6.6 mm" });
    expect(aboutOf({ ...shownFrom(holes), occurrence: 9 })).toEqual({ ids: ["f1"], occurrence: null, label: "Simple holes Ø6.6 mm" });
    // An entry of a card in the chat: it goes with the name it has there. When it lights up only some of the feature's occurrences,
    // the one zoomed in on counts among those, so no occurrence is sent: it would name another hole of the feature.
    const entry = { label: "Small holes", faces: [[3], [5]], occurrence: 1, ids: ["f1"], partial: true as const };
    expect(aboutOf(entry)).toEqual({ ids: ["f1"], occurrence: null, label: "Small holes" });
    expect(aboutWords(entry)).toBe("Small holes, 2 of 2");
    expect(aboutOf({ ...shownFrom(holes), label: "x".repeat(400) })?.label).toHaveLength(160);
    expect(aboutOf({ ...shownFrom(holes), label: "  " })).toEqual({ ids: ["f1"], occurrence: null });
    expect(aboutWords(shownFrom(holes))).toBe("Simple holes Ø6.6 mm");
    expect(aboutWords({ ...shownFrom(holes), occurrence: 1 })).toBe("Simple holes Ø6.6 mm, 2 of 4");
    // Nothing shown, or shown with no ids to send: the message is about the part.
    expect(aboutOf(null)).toBeNull();
    expect(aboutOf({ label: "", faces: [], occurrence: null, ids: [] })).toBeNull();
    expect(aboutOf({ label: "Old", faces: [[1]], occurrence: null, ids: [] })).toBeNull();
    expect(aboutWords(null)).toBe("");
  });

  it("selects by a click on a face: the occurrence of what is shown, else the most particular feature with the face", () => {
    const flat: PartFeature = { id: "s:plane", kind: "surface", label: "Flat faces", occurrences: [[0], [1], [7]] };
    const round: PartFeature = { id: "s:cylinder", kind: "surface", label: "Cylindrical faces", occurrences: [[2], [3], [4], [5]] };
    const pocket: PartFeature = { id: "f3", kind: "feature", label: "Pockets", occurrences: [[2, 7, 8, 9]] };
    const list = [holes, bends, pocket, flat, round];
    // A face of a hole: the hole it is (a recognised feature before the kind of surface, the single face before the pocket's four).
    expect(pickedFeature(list, 3, null)).toEqual({ label: "Simple holes Ø6.6 mm", faces: holes.occurrences, occurrence: 1, ids: ["f1"] });
    expect(pickedFeature(list, 2, null)?.ids).toEqual(["f1"]);
    // A face that is only a kind of surface: that surface, that face.
    expect(pickedFeature(list, 1, null)).toEqual({ label: "Flat faces", faces: flat.occurrences, occurrence: 1, ids: ["s:plane"] });
    // While the cylindrical faces are shown, a click on one of them steps to it and does not jump to the hole.
    expect(pickedFeature(list, 3, shownFrom(round))).toEqual({ ...shownFrom(round), occurrence: 1 });
    // A click elsewhere selects what is there; a face no entry has selects nothing.
    expect(pickedFeature(list, 9, shownFrom(round))?.ids).toEqual(["f3"]);
    // A face two features have goes to the one with fewer faces there: the bend's two before the pocket's four.
    expect(pickedFeature(list, 8, shownFrom(round))?.ids).toEqual(["f2"]);
    expect(pickedFeature(list, 99, shownFrom(round))).toBeNull();
    expect(pickedFeature([], 1, null)).toBeNull();
  });
});
