import { describe, expect, it } from "vitest";

import type { ProcessReview } from "@/lib/api/drawing-readings";
import type { Entry } from "@/lib/intake/conversation";
import type { IntakePlan, PlanPart } from "@/lib/intake/plan";
import { approvedFrom, approvedInWords, passedBy, preselection, reviewInWords, suggestionFor, withApproved } from "@/lib/intake/process-review";

const option = (processGroup: string, available = true) => ({ processGroup, why: `Why ${processGroup} fits.`, available });
const review: ProcessReview = {
  suggestions: [
    { part: "Sleeve", refs: ["liner/Sleeve.STEP"], understood: "A thin steel sleeve.", options: [option("Die Casting", false), option("Machining"), option("Forging")] },
    { part: "Cover", refs: ["cover.x_t (as STEP)"], understood: "A thin plastic cover.", options: [option("Plastic Molding", false), option("Rapid Prototyping", false)] },
  ],
  sources: [],
};
const part = (over: Partial<PlanPart> = {}): PlanPart => ({
  file: "sleeve.pdf", name: "Sleeve", partNumber: "S-1", quantity: 1, materialRead: null, grade: "Steel, AISI 1045", processGroup: "Machining", processReason: "The drawing says so.",
  shape: null, holes: [], unsure: [], model: "sleeve.step", ...over,
});
const plan = (parts: PlanPart[]): IntakePlan => ({ projectName: "Liner", bomName: "Parts", location: "", annualVolume: null, batchSize: null, parts, cadFiles: [] });

describe("a review of processes on the page", () => {
  it("preselects each part's first process that is costed here, and none where none is", () => {
    expect(preselection(review)).toEqual(["Machining", null]);
  });

  it("takes only a process of the part that is costed here as approved: anything else is the preselected one", () => {
    expect(approvedFrom(review, ["Forging", "Plastic Molding"])).toEqual(["Forging", null]);       // the second is not available here
    expect(approvedFrom(review, ["Die Casting", null])).toEqual(["Machining", null]);
    expect(approvedFrom(review, ["Sheet Metal"])).toEqual(["Machining", null]);                    // not one of the part's, and one missing
  });

  it("finds a part's suggestion by its drawing or its CAD file, whatever the folder, the case or a converted file's note", () => {
    expect(suggestionFor(review, part(), 2)).toBe(0);
    expect(suggestionFor(review, part({ file: "cover.png", model: "Cover.x_t" }), 2)).toBe(1);
    expect(suggestionFor(review, part({ file: "other.png", model: "other.step" }), 2)).toBe(-1);
    // One part and one suggestion are each other's, whatever the suggestion calls it.
    const one: ProcessReview = { suggestions: review.suggestions.slice(0, 1).map(suggestion => ({ ...suggestion, refs: ["the bracket"] })), sources: [] };
    expect(suggestionFor(one, part(), 1)).toBe(0);
    expect(suggestionFor(one, part(), 2)).toBe(-1);
  });

  it("gives each part of the plan what was approved, with the reason it was suggested for, and asks its grade again when the process changed", () => {
    const { model: _model, ...photo } = part({ file: "photo.png", name: "Photo" });               // only a picture: no CAD file
    const parts: PlanPart[] = [part(), part({ file: "cover.png", name: "Cover", model: "cover.x_t", processGroup: "Plastic Molding", grade: "ABS" }), photo];
    const kept = withApproved(plan(parts), review, ["Machining", null]);
    expect(kept.plan.parts[0]).toMatchObject({ processGroup: "Machining", processReason: "Why Machining fits.", grade: "Steel, AISI 1045" });   // the same process keeps its grade
    expect(kept.plan.parts[1]).toMatchObject({ processGroup: null, grade: null });                  // none of its processes is costed here
    expect(kept.left.map(left => left.name)).toEqual(["Cover"]);
    expect(kept.plan.parts[2]).toEqual(parts[2]);                                                   // a part with no CAD file is as it was
    const switched = withApproved(plan(parts), review, ["Forging", null]);
    expect(switched.plan.parts[0]).toMatchObject({ processGroup: "Forging", processReason: "Why Forging fits.", grade: null });
  });

  it("is passed by once the person wrote to the planner instead of approving, or the plan was written: only a planner's open review", () => {
    const shown = (over: Partial<Extract<Entry, { kind: "processes" }>> = {}): Entry => ({ kind: "processes", id: 5, review, from: "planner", ...over });
    const typed: Entry = { kind: "user", id: 6, text: "forge the sleeve", files: [], via: "plan", to: "planner" };
    expect(passedBy([shown()], 5)).toBe(false);
    expect(passedBy([shown(), { kind: "say", id: 6, text: "Read." }], 5)).toBe(false);
    expect(passedBy([shown(), typed], 5)).toBe(true);
    expect(passedBy([shown({ approved: ["Machining", null] }), typed], 5)).toBe(false);
    expect(passedBy([shown({ from: "ask" }), typed], 5)).toBe(false);
    expect(passedBy([typed], 5)).toBe(false);
  });

  it("says the review and what was approved in words, for the planner and for the build that follows an Ask", () => {
    expect(reviewInWords(review)).toBe("I gave these processes to review, each part's first my recommendation:\n- Sleeve [liner/Sleeve.STEP]: Die Casting (not available here), Machining, Forging\n- Cover [cover.x_t (as STEP)]: Plastic Molding (not available here), Rapid Prototyping (not available here)");
    expect(approvedInWords(review, ["Forging", null])).toBe("I approve these processes:\n- Sleeve [liner/Sleeve.STEP]: Forging\n- Cover [cover.x_t (as STEP)]: none of them is costed here, so leave it without a cost");
  });
});
