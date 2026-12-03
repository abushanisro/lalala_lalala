import { describe, expect, it } from "vitest";

import { NO_BRIEF, type DrawingReading } from "@/lib/api/drawing-readings";
import { answeredFromList, applyAnswer, matchChoice, matchesNone, narrative, NEED_KINDS, needKey, nextNeed, quantityFrom, questionFor, withBrief, type Lists, type Need } from "@/lib/intake/conversation";
import type { IntakePlan, PlanPart } from "@/lib/intake/plan";

const LISTS: Lists = {
  groups: ["Die Casting", "Forging", "Machining", "Plastic Molding", "Roto & Blow Molding", "Sand Casting", "Sheet Metal", "Stock Machining"],
  grades: ["ABS, General Purpose", "ABS, High Impact", "PC/ABS Blend", "Polypropylene, Homopolymer", "Aluminum, ANSI 6061", "Generic Aluminum, ANSI 6061 (LD30)"],
  locations: ["India", "USA", "Germany"],
};
/** A part with only its picture: it has no CAD file, so no 3D model and no cost. */
const drawn = (over: Partial<PlanPart> = {}): PlanPart => ({
  file: "mirror.png", name: "Car side mirror cover", partNumber: "mirror", quantity: 1, materialRead: null, grade: null, processGroup: null,
  processReason: null, shape: null, holes: [], unsure: [], ...over,
});
/** The same part with its own STEP file beside the picture: it is costed from that file. */
const part = (over: Partial<PlanPart> = {}): PlanPart => drawn({ model: "Mirror cover.step", ...over });
const plan = (parts: PlanPart[], over: Partial<IntakePlan> = {}): IntakePlan =>
  ({ projectName: "Mirror", bomName: "Parts from drawings", location: "", annualVolume: null, batchSize: null, parts, cadFiles: [], ...over });
const block = { kind: "block", lengthMm: 250, widthMm: 120, heightMm: 90 } as const;

describe("nextNeed", () => {
  it("asks for the process and the material of a part that has its own CAD file, then where it is made, how many a year and for how long", () => {
    expect(nextNeed(plan([part()]), [])).toEqual({ kind: "process", part: "mirror.png" });
    expect(nextNeed(plan([part({ processGroup: "Plastic Molding" })]), [])).toEqual({ kind: "grade", part: "mirror.png" });
    const costable = [part({ processGroup: "Plastic Molding", grade: "ABS, General Purpose" })];
    expect(nextNeed(plan(costable), [])).toEqual({ kind: "location", part: null });
    expect(nextNeed(plan(costable, { location: "India" }), [])).toEqual({ kind: "volume", part: null });
    expect(nextNeed(plan(costable, { location: "India", annualVolume: 10_000 }), [])).toEqual({ kind: "life", part: null });
    expect(nextNeed(plan(costable, { location: "India", annualVolume: 10_000, productionLifeYears: 5 }), [])).toBeNull();
  });

  it("never asks the size or the wall of a part: both are in its CAD file, whatever the drawing states and however it is made", () => {
    expect(NEED_KINDS).toEqual(["process", "grade", "location", "volume", "life", "ask"]);
    for (const processGroup of ["Plastic Molding", "Die Casting", "Machining", "Sheet Metal"]) {
      for (const shape of [null, block]) expect(nextNeed(plan([part({ processGroup, shape })]), [])).toEqual({ kind: "grade", part: "mirror.png" });
    }
  });

  it("asks nothing about a part that has only a drawing or a picture: it has no 3D model, so no cost a question could serve", () => {
    expect(nextNeed(plan([drawn()]), [])).toBeNull();
    expect(nextNeed(plan([drawn({ shape: block, processGroup: "Plastic Molding", grade: "ABS, General Purpose" })]), [])).toBeNull();   // not even where it is made
    // Beside a part that has its CAD file, only that part is asked about.
    const two = plan([drawn(), part({ file: "bracket.pdf", name: "Bracket", model: "bracket.step" })]);
    expect(nextNeed(two, [])).toEqual({ kind: "process", part: "bracket.pdf" });
  });

  it("goes on to the production life when the yearly quantity is skipped, and asks neither once the place is skipped: there is then no cost", () => {
    const costable = [part({ processGroup: "Plastic Molding", grade: "ABS, General Purpose" })];
    expect(nextNeed(plan(costable, { location: "India" }), ["volume:"])).toEqual({ kind: "life", part: null });
    expect(nextNeed(plan(costable, { location: "India" }), ["volume:", "life:"])).toBeNull();
    expect(nextNeed(plan(costable), ["location:"])).toBeNull();
  });

  it("asks nothing more about a part the person skipped a question for, and does not ask where when no part can be costed", () => {
    const skipped = [needKey({ kind: "process", part: "mirror.png" })];
    expect(nextNeed(plan([part()]), skipped)).toBeNull();
    const two = plan([part(), part({ file: "b.png", name: "Bracket", model: "b.step" })]);
    expect(nextNeed(two, skipped)).toEqual({ kind: "process", part: "b.png" });
    expect(nextNeed(plan([part({ processGroup: "Plastic Molding" })]), [needKey({ kind: "grade", part: "mirror.png" })])).toBeNull();
  });

  it("does not ask again where the parts are made once that was skipped", () => {
    const ready = plan([part({ processGroup: "Machining", grade: "Aluminum, ANSI 6061" })]);
    expect(nextNeed(ready, [needKey({ kind: "location", part: null })])).toBeNull();
  });
});

describe("questionFor", () => {
  it("offers the processes of the family the drawing points to, with the one it means as the pick and its reason", () => {
    const q = questionFor({ kind: "process", part: "mirror.png" }, plan([part()]), LISTS, { family: "plastic_molding", reason: "The form is a moulded cover." });
    expect(q.text).toBe("Which process makes Car side mirror cover?");
    expect(q.options.map(o => o.value)).toEqual(["Plastic Molding", "Roto & Blow Molding"]);
    expect(q.pick).toBe("Plastic Molding");
    expect(q.options[0]).toEqual({ value: "Plastic Molding", why: "The form is a moulded cover." });
    expect(q.choices).toEqual(LISTS.groups);
  });

  it("offers the casting processes with no pick, and the common processes when the drawing points to none", () => {
    const casting = questionFor({ kind: "process", part: "mirror.png" }, plan([part()]), LISTS, { family: "casting", reason: "Cast boss." });
    expect(casting.options.map(o => o.value)).toEqual(["Die Casting", "Sand Casting"]);
    expect(casting.pick).toBeNull();
    const none = questionFor({ kind: "process", part: "mirror.png" }, plan([part()]), LISTS, null);
    expect(none.options.map(o => o.value)).toEqual(["Machining", "Sheet Metal", "Plastic Molding", "Die Casting", "Sand Casting"]);   // five at most
    expect(none.pick).toBeNull();
  });

  it("offers the processes suggested for the part, the likeliest first and recommended, each with why; the drawing's own stays first", () => {
    const ranked = [{ choice: "Sand Casting", why: "A large housing in small numbers." }, { choice: "Die Casting", why: "If many are made." }, { choice: "Welding", why: "Not a process here." }];
    const cast = questionFor({ kind: "process", part: "mirror.png" }, plan([part()]), LISTS, { family: "casting", reason: "Cast boss." }, ranked);
    expect(cast.options).toEqual([{ value: "Sand Casting", why: "A large housing in small numbers." }, { value: "Die Casting", why: "If many are made." }]);
    expect(cast.pick).toBe("Sand Casting");
    expect(cast.hint).toMatch(/^These fit what the part is, the likeliest first\./);
    const moulded = questionFor({ kind: "process", part: "mirror.png" }, plan([part()]), LISTS, { family: "plastic_molding", reason: "A thin moulded cover." }, [{ choice: "Roto & Blow Molding", why: "If it is hollow all round." }]);
    expect(moulded.options).toEqual([{ value: "Plastic Molding", why: "A thin moulded cover." }, { value: "Roto & Blow Molding", why: "If it is hollow all round." }]);
    expect(moulded.pick).toBe("Plastic Molding");
  });

  it("asks how many are made a year and for how long with what is suggested for the part first and recommended, else the usual ones with none picked", () => {
    const job = plan([part({ processGroup: "Plastic Molding", grade: "ABS, General Purpose" })], { location: "India" });
    const usual = questionFor({ kind: "volume", part: null }, job, LISTS);
    expect(usual).toMatchObject({ text: "How many are made in a year?", pick: null, options: [{ value: "1,000" }, { value: "10,000" }, { value: "50,000" }, { value: "100,000" }, { value: "500,000" }] });
    expect(usual.skip).toBe("Skip, and it is costed with no yearly quantity: as a batch of one.");
    const car = questionFor({ kind: "volume", part: null }, job, LISTS, null, [{ choice: "100,000", why: "A car part." }, { choice: "50,000", why: "A smaller model." }, { choice: "7", why: "Not on the list." }]);
    expect(car.options).toEqual([{ value: "100,000", why: "A car part." }, { value: "50,000", why: "A smaller model." }]);
    expect(car.pick).toBe("100,000");
    const life = questionFor({ kind: "life", part: null }, job, LISTS, null, [{ choice: "5 years", why: "A car model's run." }]);
    expect(life).toMatchObject({ text: "For how many years are they made?", pick: "5 years", options: [{ value: "5 years", why: "A car model's run." }] });
    expect(questionFor({ kind: "life", part: null }, job, LISTS).options.map(o => o.value)).toEqual(["1 year", "3 years", "5 years", "7 years", "10 years"]);
  });

  it("lists the grades that share a word with the drawing's material, picking none by itself; with no material, it asks to search", () => {
    const named = questionFor({ kind: "grade", part: "mirror.png" }, plan([part({ materialRead: "AL 6061-T6", processGroup: "Machining" })]), LISTS);
    expect(named.pick).toBeNull();
    expect(named.options).toEqual([{ value: "Aluminum, ANSI 6061" }, { value: "Generic Aluminum, ANSI 6061 (LD30)" }]);
    const silent = questionFor({ kind: "grade", part: "mirror.png" }, plan([part({ processGroup: "Plastic Molding" })]), LISTS);
    expect(silent.options).toEqual([]);
    expect(silent.pick).toBeNull();
    expect(silent.hint).toMatch(/names no material/);
    expect(silent.choices).toEqual(LISTS.grades);
  });

  it("asks the place from the list", () => {
    const where = questionFor({ kind: "location", part: null }, plan([part()]), LISTS);
    expect(where.options.map(o => o.value)).toEqual(["India", "USA", "Germany"]);
    expect(where.skip).toBe("Skip, and the parts are created without a cost.");
  });

  it("offers the grades the model suggests first, the first one picked, when the drawing names no material", () => {
    const moulded = plan([part({ processGroup: "Plastic Molding" })]);
    const lists = { ...LISTS, grades: ["ABS, General Purpose", "ABS, High Impact", "PC/ABS Blend"] };
    const suggested = [{ choice: "ABS, High Impact", why: "Exterior trim takes knocks." }, { choice: "Unobtainium", why: "Not a grade here." }, { choice: "PC/ABS Blend", why: "" }];
    const asked = questionFor({ kind: "grade", part: "mirror.png" }, moulded, lists, null, suggested);
    expect(asked.pick).toBe("ABS, High Impact");
    expect(asked.options).toEqual([{ value: "ABS, High Impact", why: "Suggested. Exterior trim takes knocks." }, { value: "PC/ABS Blend", why: "Suggested." }]);
    expect(asked.hint).toBe("The drawing names no material. These are suggested from what the part is: choose one, or type one to search the Plastic Molding materials.");
    expect(questionFor({ kind: "grade", part: "mirror.png" }, moulded, lists).hint).toBe("The drawing names no material. Type a grade to search the Plastic Molding materials.");
  });

  it("offers what the database gives in place of a stated material it could not decide: its closest grades first, in its own words", () => {
    const stated = plan([part({ processGroup: "Machining", materialRead: "AL 6063-T5" })]);
    const lists = { ...LISTS, grades: ["Aluminum, ANSI 6061", "Aluminum, ANSI 7050"], stated: '"AL 6063-T5" is in the database as Aluminum, ANSI 6063 (Sheet Metal), which is not a material of this process. These are the process\'s materials closest to it.' };
    const closest = [{ choice: "Aluminum, ANSI 6061", why: "Same type (Aluminum): density 2700 against 2700 kg/m³." }, { choice: "Aluminum, ANSI 7050", why: "Same type (Aluminum): density 2830 against 2700 kg/m³." }];
    const asked = questionFor({ kind: "grade", part: "mirror.png" }, stated, lists, null, closest);
    expect(asked.pick).toBe("Aluminum, ANSI 6061");
    // The reasons are the database's: nothing here is a suggestion of the model's.
    expect(asked.options).toEqual([{ value: "Aluminum, ANSI 6061", why: closest[0]!.why }, { value: "Aluminum, ANSI 7050", why: closest[1]!.why }]);
    expect(asked.hint).toBe(`The drawing says "AL 6063-T5". ${lists.stated}`);
  });

  it("matches no grade to a stated material by itself: a grade is offered only as the database, or a suggestion, gave it", () => {
    const named = plan([part({ processGroup: "Machining", materialRead: "AL 6061-T6" })]);
    const lists = { ...LISTS, grades: ["Aluminum, ANSI 6061", "Aluminum, ANSI 7050"] };
    const asked = questionFor({ kind: "grade", part: "mirror.png" }, named, lists, null, [{ choice: "Aluminum, ANSI 7050", why: "Stronger." }]);
    expect(asked.pick).toBe("Aluminum, ANSI 7050");
    expect(asked.options[0]).toEqual({ value: "Aluminum, ANSI 7050", why: "Suggested. Stronger." });
    expect(asked.hint).toBe('The drawing says "AL 6061-T6". Choose the grade it means, or type one to search.');
  });

  it("knows which typed words are worth asking the model about: no listed answer holds them, and the answers are a list", () => {
    const groups = ["Machining", "Plastic Molding", "Sheet Metal"];
    expect(["injection moulding", "CNC", "  plastic moulding "].map(typed => matchesNone(typed, groups))).toEqual([true, true, true]);
    expect(["plastic", "molding", "Sheet Metal", "", "   "].map(typed => matchesNone(typed, groups))).toEqual([false, false, false, false, false]);
    const sized = plan([part({ processGroup: "Plastic Molding", shape: block })]);
    const listed = (kind: Need["kind"]) => answeredFromList(questionFor({ kind, part: kind === "process" || kind === "grade" ? "mirror.png" : null }, sized, LISTS));
    expect((["process", "grade", "location", "volume", "life"] as const).map(listed)).toEqual([true, true, true, false, false]);
  });

});

describe("matchChoice", () => {
  it("takes the same text whatever its case, or the only choice holding every word typed", () => {
    expect(matchChoice("plastic molding", LISTS.groups)).toEqual({ value: "Plastic Molding" });
    expect(matchChoice("  pc abs ", LISTS.grades)).toEqual({ value: "PC/ABS Blend" });
    expect(matchChoice("abs", LISTS.grades)).toEqual({ error: 'Several match "abs": ABS, General Purpose; ABS, High Impact; PC/ABS Blend. Type more of the name.' });
    expect(matchChoice("titanium", LISTS.grades)).toEqual({ error: 'Nothing here is called "titanium".' });
    expect(matchChoice("  ", LISTS.grades)).toEqual({ error: "Choose an answer, or type one." });
  });
});

describe("applyAnswer", () => {
  const q = (kind: "process" | "grade" | "location", p: IntakePlan) => questionFor({ kind, part: kind === "location" ? null : "mirror.png" }, p, LISTS);

  it("sets the process (and forgets a grade chosen for another one), the grade and the place", () => {
    const start = plan([part({ grade: "Aluminum, ANSI 6061" })]);
    const processed = applyAnswer(start, q("process", start), "plastic molding");
    expect(processed).toMatchObject({ said: "Plastic Molding", plan: { parts: [{ processGroup: "Plastic Molding", grade: null }] } });
    if ("error" in processed) throw new Error(processed.error);
    const graded = applyAnswer(processed.plan, q("grade", processed.plan), "ABS, High Impact");
    expect(graded).toMatchObject({ said: "ABS, High Impact", plan: { parts: [{ grade: "ABS, High Impact", model: "Mirror cover.step" }] } });
    if ("error" in graded) throw new Error(graded.error);
    expect(applyAnswer(graded.plan, q("location", graded.plan), "india")).toMatchObject({ said: "India", plan: { location: "India" } });
  });

  it("says why an answer cannot be used, and leaves the plan as it was", () => {
    const start = plan([part({ processGroup: "Plastic Molding" })]);
    expect(applyAnswer(start, q("grade", start), "unobtainium")).toEqual({ error: 'Nothing here is called "unobtainium".' });
    expect(applyAnswer(start, q("process", start), "welding")).toEqual({ error: 'Nothing here is called "welding".' });
  });
});

describe("narrative", () => {
  const reading = (over: Partial<DrawingReading> = {}): DrawingReading => ({
    isDrawing: true, partName: "Car side mirror cover", partNumber: null, revision: null, material: null, units: null, quantity: null,
    process: { family: "plastic_molding", reason: "The form is a thin moulded cover." }, shape: null, holes: [], tightestToleranceMm: null,
    surfaceFinishRaUm: null, notes: [], unsure: [], ...over,
  });

  it("says what the part is, what indicates its process, and what the picture does not give", () => {
    expect(narrative(reading(), "mirror.png")).toBe("This is Car side mirror cover. The form is a thin moulded cover. It names no material. It gives no overall size.");
  });

  it("says nothing of a 3D model: none is made from what was seen, whatever a reading kept from before still holds", () => {
    const older = { ...reading({ partName: null, process: { family: "machining", reason: "A plate with a bored boss." }, unsure: ["No size is given."] }), sketch: { solids: [{ what: "boss" }] }, shows: "shaded_picture" } as DrawingReading;
    expect(narrative(older, "flange.png")).toBe("This is a picture of a part. A plate with a bored boss. It names no material. It gives no overall size. Not clear to me: No size is given.");
  });

  it("gives the material and the size when the drawing has them, and what was not clear", () => {
    const text = narrative(reading({ partNumber: "BRKT-1", material: "AL 6061-T6", process: null, shape: block, unsure: ["The drill depth is not stated."] }), "b.png");
    expect(text).toBe("This is Car side mirror cover (BRKT-1). Material on the drawing: AL 6061-T6. Overall: Block 250 × 120 × 90 mm. Not clear to me: The drill depth is not stated.");
  });

  it("says when a file is not a part at all", () => {
    expect(narrative(reading({ isDrawing: false }), "cat.png")).toBe("cat.png is not a drawing or a picture of a manufactured part, so it is left out.");
  });

  it("says the tolerances the drawing states, as written, and names apart the ones it could not read clearly", () => {
    const tolerance = (over: object) => ({ kind: "size" as const, stated: "Ø4.46 ±0.01", characteristic: null, nominalMm: 4.46, diameter: true, bandMm: 0.02, fit: null, count: 2, unsure: false, ...over });
    const text = narrative(reading({
      generalTolerance: "ISO 2768-mK",
      tolerances: [
        tolerance({}),
        tolerance({ kind: "geometric", stated: "flatness 0.05", characteristic: "flatness", nominalMm: null, diameter: false, bandMm: 0.05, count: 1 }),
        tolerance({ kind: "geometric", stated: "position Ø0.05 A B", characteristic: "position", bandMm: 0.05, count: 1, unsure: true }),
      ],
    }), "bracket.pdf");
    expect(text).toContain(" Tolerances: Ø4.46 ±0.01 (×2), flatness 0.05; general ISO 2768-mK. To check: position Ø0.05 A B.");
    // A drawing that states none, and a reading made before tolerances were read, say nothing of them.
    expect(narrative(reading({ tolerances: [], generalTolerance: null }), "bracket.pdf")).not.toContain("Tolerances");
    expect(narrative(reading(), "bracket.pdf")).not.toContain("Tolerances");
  });
});

describe("the yearly quantity and the production life", () => {
  const job = plan([part({ processGroup: "Plastic Molding", grade: "ABS, General Purpose" })], { location: "India" });
  const volume = questionFor({ kind: "volume", part: null }, job, LISTS), life = questionFor({ kind: "life", part: null }, job, LISTS);

  it("reads a quantity as people write it", () => {
    expect(["10000", "10,000", "10k", "1.5 lakh", "2 million", "about 5000 pieces", "25 K per year"].map(quantityFrom)).toEqual([10_000, 10_000, 10_000, 150_000, 2_000_000, 5000, 25_000]);
    expect(["many", "", "0"].map(quantityFrom)).toEqual([null, null, null]);
  });

  it("takes a chosen or a typed quantity, and says what cannot be read", () => {
    expect(applyAnswer(job, volume, "50,000")).toMatchObject({ plan: { annualVolume: 50_000 }, said: "50,000 a year" });
    expect(applyAnswer(job, volume, "2 lakh")).toMatchObject({ plan: { annualVolume: 200_000 }, said: "200,000 a year" });
    expect(applyAnswer(job, volume, "a lot")).toEqual({ error: "Type how many are made in a year as a number, like 10000, 10k or 1 lakh." });
  });

  it("takes a production life in years or months, within what a cost request takes", () => {
    expect(applyAnswer(job, life, "5 years")).toMatchObject({ plan: { productionLifeYears: 5 }, said: "5 years" });
    expect(applyAnswer(job, life, "1")).toMatchObject({ plan: { productionLifeYears: 1 }, said: "1 year" });
    expect(applyAnswer(job, life, "18 months")).toMatchObject({ plan: { productionLifeYears: 1.5 }, said: "1.5 years" });
    expect(applyAnswer(job, life, "500")).toEqual({ error: "Type the number of years it is made for, between 0.1 and 100." });
    expect(applyAnswer(job, life, "long")).toEqual({ error: "Type the number of years it is made for, between 0.1 and 100." });
  });
});

describe("what the person's own words state", () => {
  const brief = { annualVolume: 50_000, productionLifeYears: 5, location: "India" };

  it("is put into the plan and told, so it is not asked again", () => {
    const stated = withBrief(plan([part()]), brief, LISTS.locations);
    expect(stated.plan).toMatchObject({ location: "India", annualVolume: 50_000, productionLifeYears: 5 });
    expect(stated.taken).toEqual(["made in India", "50,000 a year", "made for 5 years"]);
  });

  it("takes how the person says the part is made over what the picture suggests, and does not ask the process", () => {
    const seen = plan([part({ processGroup: "Sand Casting", processReason: "The form is typical of a cast body." })]);
    const stated = withBrief(seen, { ...NO_BRIEF, process: "machining" }, LISTS.locations, LISTS.groups);
    expect(stated.plan.parts[0]).toMatchObject({ processGroup: "Machining", processReason: "You wrote how it is made: Machining." });
    expect(stated.taken).toEqual(["made by Machining"]);
    expect(nextNeed(withBrief(plan([part({ processGroup: null })]), { ...NO_BRIEF, process: "machining" }, LISTS.locations, LISTS.groups).plan, [])?.kind).not.toBe("process");
    // A way of making it that the platform has no group for is not taken, and a brief kept from before it was read states none.
    expect(withBrief(seen, { ...NO_BRIEF, process: "forging" }, LISTS.locations, ["Machining"]).plan).toEqual(seen);
    const { process: _process, ...old } = NO_BRIEF;
    expect(withBrief(seen, old, LISTS.locations, LISTS.groups)).toEqual({ plan: seen, taken: [] });
  });

  it("leaves the plan as it is when nothing is stated, and takes no place the parts cannot be made in", () => {
    const empty = plan([part()]);
    expect(withBrief(empty, NO_BRIEF, LISTS.locations)).toEqual({ plan: empty, taken: [] });
    expect(withBrief(empty, { ...NO_BRIEF, location: "Atlantis" }, LISTS.locations)).toEqual({ plan: empty, taken: [] });
  });

  it("takes no size and no wall from the words, also from a brief kept from before: neither is part of a plan", () => {
    const older = { ...brief, wallMm: 2, sizeMm: [250, 120, 90] };
    const stated = withBrief(plan([part({ shape: block })]), older, LISTS.locations);
    expect(stated.plan.parts[0]?.shape).toEqual(block);          // what the drawing states stays as it was read
    expect(stated.taken).toEqual(["made in India", "50,000 a year", "made for 5 years"]);
  });
});
