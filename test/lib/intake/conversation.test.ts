import { describe, expect, it } from "vitest";

import { NO_BRIEF, type DrawingReading } from "@/lib/api/drawing-readings";
import {
  answeredFromList, applyAnswer, hollowProne, matchChoice, matchesNone, narrative, needKey, nextNeed, quantityFrom, questionFor, sizeFrom, statedAnswer, withBrief, type Lists,
} from "@/lib/intake/conversation";
import type { IntakePlan, PlanPart } from "@/lib/intake/plan";

const LISTS: Lists = {
  groups: ["Die Casting", "Forging", "Machining", "Plastic Molding", "Roto & Blow Molding", "Sand Casting", "Sheet Metal", "Stock Machining"],
  grades: ["ABS, General Purpose", "ABS, High Impact", "PC/ABS Blend", "Polypropylene, Homopolymer", "Aluminum, ANSI 6061", "Generic Aluminum, ANSI 6061 (LD30)"],
  locations: ["India", "USA", "Germany"],
};
const part = (over: Partial<PlanPart> = {}): PlanPart => ({
  file: "mirror.png", name: "Car side mirror cover", partNumber: "mirror", quantity: 1, materialRead: null, grade: null, processGroup: null,
  processReason: null, shape: null, holes: [], unsure: [], ...over,
});
const plan = (parts: PlanPart[], over: Partial<IntakePlan> = {}): IntakePlan =>
  ({ projectName: "Mirror", bomName: "Parts from drawings", location: "", annualVolume: null, batchSize: null, parts, cadFiles: [], ...over });
const block = { kind: "block", lengthMm: 250, widthMm: 120, heightMm: 90 } as const;
const shell = { kind: "shell", lengthMm: 250, widthMm: 120, heightMm: 90, wallMm: 2.5 } as const;

describe("nextNeed", () => {
  it("asks for a part's process, then its size, then whether it is hollow, then its material, then where it is made, how many a year and for how long", () => {
    expect(nextNeed(plan([part()]), [])).toEqual({ kind: "process", part: "mirror.png" });
    expect(nextNeed(plan([part({ processGroup: "Plastic Molding" })]), [])).toEqual({ kind: "size", part: "mirror.png" });
    expect(nextNeed(plan([part({ processGroup: "Plastic Molding", shape: block })]), [])).toEqual({ kind: "wall", part: "mirror.png" });
    expect(nextNeed(plan([part({ processGroup: "Plastic Molding", shape: shell })]), [])).toEqual({ kind: "grade", part: "mirror.png" });
    expect(nextNeed(plan([part({ processGroup: "Plastic Molding", shape: shell, grade: "ABS, General Purpose" })]), [])).toEqual({ kind: "location", part: null });
    const costable = [part({ processGroup: "Plastic Molding", shape: shell, grade: "ABS, General Purpose" })];
    expect(nextNeed(plan(costable, { location: "India" }), [])).toEqual({ kind: "volume", part: null });
    expect(nextNeed(plan(costable, { location: "India", annualVolume: 10_000 }), [])).toEqual({ kind: "life", part: null });
    expect(nextNeed(plan(costable, { location: "India", annualVolume: 10_000, productionLifeYears: 5 }), [])).toBeNull();
  });

  it("asks neither the size nor the wall of a part that has its own 3D model: both are in the model", () => {
    const own = { model: "Mirror cover.step" };
    expect(nextNeed(plan([part(own)]), [])).toEqual({ kind: "process", part: "mirror.png" });           // how it is made is still asked
    expect(nextNeed(plan([part({ ...own, processGroup: "Plastic Molding" })]), [])).toEqual({ kind: "grade", part: "mirror.png" });
    expect(nextNeed(plan([part({ ...own, processGroup: "Plastic Molding", shape: block })]), [])).toEqual({ kind: "grade", part: "mirror.png" });   // a block read from the drawing is not what is costed
    expect(nextNeed(plan([part({ ...own, processGroup: "Plastic Molding", grade: "ABS, General Purpose" })]), [])).toEqual({ kind: "location", part: null });
    expect(nextNeed(plan([part({ ...own, processGroup: "Plastic Molding", grade: "ABS, General Purpose" })], { location: "India" }), [])).toEqual({ kind: "volume", part: null });
  });

  it("goes on to the production life when the yearly quantity is skipped, and asks neither once the place is skipped: there is then no cost", () => {
    const costable = [part({ processGroup: "Plastic Molding", shape: shell, grade: "ABS, General Purpose" })];
    expect(nextNeed(plan(costable, { location: "India" }), ["volume:"])).toEqual({ kind: "life", part: null });
    expect(nextNeed(plan(costable, { location: "India" }), ["volume:", "life:"])).toBeNull();
    expect(nextNeed(plan(costable), ["location:"])).toBeNull();
  });

  it("asks whether a part is hollow only when it is moulded or cast and known as a block, and only once", () => {
    expect([null, "Machining", "Sheet Metal", "Forging"].map(hollowProne)).toEqual([false, false, false, false]);
    expect(["Plastic Molding", "Die Casting", "Sand Casting", "Casting Investment", "Roto & Blow Molding"].map(hollowProne)).toEqual([true, true, true, true, true]);
    expect(nextNeed(plan([part({ processGroup: "Machining", shape: block })]), [])).toEqual({ kind: "grade", part: "mirror.png" });
    const settled = [needKey({ kind: "wall", part: "mirror.png" })];
    expect(nextNeed(plan([part({ processGroup: "Die Casting", shape: block })]), settled)).toEqual({ kind: "grade", part: "mirror.png" });   // said to be solid: its other questions go on
  });

  it("asks nothing more about a part the person skipped a question for, and does not ask where when no part can be costed", () => {
    const skipped = [needKey({ kind: "size", part: "mirror.png" })];
    expect(nextNeed(plan([part({ processGroup: "Plastic Molding" })]), skipped)).toBeNull();
    const two = plan([part({ processGroup: "Plastic Molding" }), part({ file: "b.png", name: "Bracket" })]);
    expect(nextNeed(two, skipped)).toEqual({ kind: "process", part: "b.png" });
  });

  it("does not ask again where the parts are made once that was skipped", () => {
    const ready = plan([part({ processGroup: "Machining", shape: block, grade: "Aluminum, ANSI 6061" })]);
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
    const job = plan([part({ processGroup: "Plastic Molding", shape: shell, grade: "ABS, General Purpose" })], { location: "India" });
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

  it("offers the grades the drawing's material names, the exact one as the pick; with no material, it asks to search", () => {
    const named = questionFor({ kind: "grade", part: "mirror.png" }, plan([part({ materialRead: "AL 6061-T6", processGroup: "Machining" })]), LISTS);
    expect(named.pick).toBe("Aluminum, ANSI 6061");
    expect(named.options.map(o => o.value)).toEqual(["Aluminum, ANSI 6061", "Generic Aluminum, ANSI 6061 (LD30)"]);
    expect(named.options[0]?.why).toBe('The drawing says "AL 6061-T6".');
    const silent = questionFor({ kind: "grade", part: "mirror.png" }, plan([part({ processGroup: "Plastic Molding" })]), LISTS);
    expect(silent.options).toEqual([]);
    expect(silent.pick).toBeNull();
    expect(silent.hint).toMatch(/names no material/);
    expect(silent.choices).toEqual(LISTS.grades);
  });

  it("asks a size in the person's own words, and the place from the list", () => {
    const size = questionFor({ kind: "size", part: "mirror.png" }, plan([part({ processGroup: "Plastic Molding" })]), LISTS);
    expect(size.options).toEqual([]);
    expect(size.choices).toEqual([]);
    expect(size.skip).toBe("Skip, and the part is created without a cost.");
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

  it("keeps the grade the drawing names as the pick, ahead of what is suggested", () => {
    const named = plan([part({ processGroup: "Machining", materialRead: "AL 6061-T6" })]);
    const lists = { ...LISTS, grades: ["Aluminum, ANSI 6061", "Aluminum, ANSI 7050"] };
    const asked = questionFor({ kind: "grade", part: "mirror.png" }, named, lists, null, [{ choice: "Aluminum, ANSI 7050", why: "Stronger." }]);
    expect(asked.pick).toBe("Aluminum, ANSI 6061");
    expect(asked.options.slice(0, 2)).toEqual([{ value: "Aluminum, ANSI 6061", why: 'The drawing says "AL 6061-T6".' }, { value: "Aluminum, ANSI 7050", why: "Suggested. Stronger." }]);
  });

  it("knows which typed words are worth asking the model about: no listed answer holds them, and the answers are a list", () => {
    const groups = ["Machining", "Plastic Molding", "Sheet Metal"];
    expect(["injection moulding", "CNC", "  plastic moulding "].map(typed => matchesNone(typed, groups))).toEqual([true, true, true]);
    expect(["plastic", "molding", "Sheet Metal", "", "   "].map(typed => matchesNone(typed, groups))).toEqual([false, false, false, false, false]);
    const sized = plan([part({ processGroup: "Plastic Molding", shape: block })]);
    const listed = (kind: "process" | "size" | "wall" | "grade" | "location") => answeredFromList(questionFor({ kind, part: kind === "location" ? null : "mirror.png" }, sized, LISTS));
    expect((["process", "grade", "location", "size", "wall", "volume", "life"] as const).map(listed)).toEqual([true, true, true, false, false, false, false]);
  });

  it("asks how thick a moulded part's wall is, offering the usual walls with Solid last, and says a skip costs it as a block", () => {
    const wall = questionFor({ kind: "wall", part: "mirror.png" }, plan([part({ processGroup: "Plastic Molding", shape: block })]), LISTS);
    expect(wall.text).toBe("How thick is the wall of Car side mirror cover?");
    expect(wall.hint).toMatch(/Choose its wall thickness, or type one in mm/);
    expect(wall.options).toEqual([{ value: "1.5 mm" }, { value: "2 mm" }, { value: "2.5 mm" }, { value: "3 mm" }, { value: "Solid", why: "Not hollow: all of the 250 × 120 × 90 mm is material." }]);   // five at most
    expect(wall.choices).toEqual(["1.5 mm", "2 mm", "2.5 mm", "3 mm", "4 mm", "Solid"]);
    expect(wall.pick).toBeNull();
    expect(wall.skip).toBe("Skip, and it is costed as a solid block.");
  });

  it("picks the wall the model suggests first, and Solid only when the model itself names it first", () => {
    const sized = plan([part({ processGroup: "Plastic Molding", shape: block })]);
    const cover = questionFor({ kind: "wall", part: "mirror.png" }, sized, LISTS, null, [{ choice: "3 mm", why: "A large cover." }, { choice: "9 mm", why: "Not offered." }, { choice: "Solid", why: "" }]);
    expect(cover.pick).toBe("3 mm");
    expect(cover.options.map(o => o.value)).toEqual(["3 mm", "1.5 mm", "2 mm", "2.5 mm", "Solid"]);
    expect(cover.options[0]).toEqual({ value: "3 mm", why: "Suggested. A large cover." });
    const knob = questionFor({ kind: "wall", part: "mirror.png" }, sized, LISTS, null, [{ choice: "Solid", why: "A knob is a compact body." }, { choice: "4 mm", why: "If moulded hollow." }]);
    expect(knob.pick).toBe("Solid");
    expect(knob.options.at(-1)).toEqual({ value: "Solid", why: "Suggested. A knob is a compact body. Not hollow: all of the 250 × 120 × 90 mm is material." });
    expect(knob.options[0]).toEqual({ value: "4 mm", why: "Suggested. If moulded hollow." });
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

describe("sizeFrom", () => {
  it("reads three numbers as a block, largest first, in millimetres", () => {
    expect(sizeFrom("120 x 250 x 90", null)).toEqual({ kind: "block", lengthMm: 250, widthMm: 120, heightMm: 90 });
    expect(sizeFrom("250×120×90 mm", "Plastic Molding")).toEqual(block);
    expect(sizeFrom("250, 120, 90", null)).toEqual(block);
    expect(sizeFrom("about 25 cm by 12 cm by 9 cm", null)).toEqual(block);
    expect(sizeFrom('10" x 5" x 2"', null)).toEqual({ kind: "block", lengthMm: 254, widthMm: 127, heightMm: 50.8 });
  });

  it("reads a sheet when the process is sheet metal, and a round part from a diameter and a length", () => {
    expect(sizeFrom("300 x 200 x 2", "Sheet Metal")).toEqual({ kind: "sheet", lengthMm: 300, widthMm: 200, thicknessMm: 2 });
    expect(sizeFrom("⌀40 x 120", "Machining")).toEqual({ kind: "turned", segments: [{ diameterMm: 40, lengthMm: 120 }], boreDiameterMm: null });
    expect(sizeFrom("dia 40 length 120", null)).toEqual({ kind: "turned", segments: [{ diameterMm: 40, lengthMm: 120 }], boreDiameterMm: null });
  });

  it("does not read the word in as inches, and refuses what is not a size", () => {
    expect(sizeFrom("size in mm: 250 120 90", null)).toEqual(block);
    for (const typed of ["big", "250 x 120", "0 x 10 x 10", "1 2 3 4", "99999 x 10 x 10"]) expect(sizeFrom(typed, null)).toBeNull();
  });
});

describe("applyAnswer", () => {
  const q = (kind: "process" | "size" | "wall" | "grade" | "location", p: IntakePlan) => questionFor({ kind, part: kind === "location" ? null : "mirror.png" }, p, LISTS);

  it("sets the process (and forgets a grade chosen for another one), the size, the grade and the place", () => {
    const start = plan([part({ grade: "Aluminum, ANSI 6061" })]);
    const processed = applyAnswer(start, q("process", start), "plastic molding");
    expect(processed).toMatchObject({ said: "Plastic Molding", plan: { parts: [{ processGroup: "Plastic Molding", grade: null }] } });
    if ("error" in processed) throw new Error(processed.error);
    const sized = applyAnswer(processed.plan, q("size", processed.plan), "250 x 120 x 90");
    expect(sized).toMatchObject({ said: "Block 250 × 120 × 90 mm", plan: { parts: [{ shape: block }] } });
    if ("error" in sized) throw new Error(sized.error);
    const graded = applyAnswer(sized.plan, q("grade", sized.plan), "ABS, High Impact");
    expect(graded).toMatchObject({ said: "ABS, High Impact", plan: { parts: [{ grade: "ABS, High Impact" }] } });
    if ("error" in graded) throw new Error(graded.error);
    expect(applyAnswer(graded.plan, q("location", graded.plan), "india")).toMatchObject({ said: "India", plan: { location: "India" } });
  });

  it("makes a block a shell from its wall thickness, keeps it a block when it is solid, and refuses a wall that leaves nothing hollow", () => {
    const sized = plan([part({ processGroup: "Plastic Molding", shape: block })]);
    expect(applyAnswer(sized, q("wall", sized), "2.5 mm")).toMatchObject({ said: "Hollow 250 × 120 × 90 mm, 2.5 mm wall", plan: { parts: [{ shape: shell }] } });
    expect(applyAnswer(sized, q("wall", sized), "solid")).toEqual({ plan: sized, said: "Solid" });
    // Holes the drawing gave stay with the part, so the cost's note can say they are not in the shell.
    const holed = plan([part({ processGroup: "Plastic Molding", shape: block, holes: [{ diameterMm: 4, depthMm: null, count: 4, thread: null }] })]);
    expect(applyAnswer(holed, q("wall", holed), "2.5")).toMatchObject({ plan: { parts: [{ shape: shell, holes: [{ count: 4 }] }] } });
    expect(applyAnswer(sized, q("wall", sized), "60")).toEqual({ error: "A wall of 60 mm leaves nothing hollow in a part 120 mm wide and 90 mm high." });
    expect(applyAnswer(sized, q("wall", sized), "thin")).toEqual({ error: "Type the wall thickness in mm, like 2.5, or choose Solid." });
  });

  it("says why an answer cannot be used, and leaves the plan as it was", () => {
    const start = plan([part({ processGroup: "Plastic Molding" })]);
    expect(applyAnswer(start, q("size", start), "quite big")).toEqual({ error: expect.stringMatching(/does not read as a size/) as string });
    expect(applyAnswer(start, q("grade", start), "unobtainium")).toEqual({ error: 'Nothing here is called "unobtainium".' });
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

  it("says what was seen in the part, when it was seen to be put together from bodies and cuts: the model is built from that", () => {
    const sketch = { solids: [
      { op: "add" as const, kind: "box" as const, axis: "z" as const, lo: [0, 0, 0] as [number, number, number], hi: [100, 62, 8] as [number, number, number], corner: 5, what: "base plate" },
      { op: "add" as const, kind: "cylinder" as const, axis: "z" as const, lo: [33, 14, 8] as [number, number, number], hi: [67, 48, 34] as [number, number, number], corner: 0, what: "boss" },
      { op: "cut" as const, kind: "cylinder" as const, axis: "z" as const, lo: [42, 23, 0] as [number, number, number], hi: [58, 39, 34] as [number, number, number], corner: 0, what: "bore" },
    ] };
    expect(narrative(reading({ partName: null, process: { family: "machining", reason: "A plate with a bored boss." }, sketch, unsure: ["No size is given."] }), "flange.png"))
      .toBe("This is a picture of a part. A plate with a bored boss. It names no material. It gives no overall size. Seen in it: base plate, boss, bore. The 3D model is put together from these, in proportion to the overall size. Not clear to me: No size is given.");
  });

  it("gives the material and the size when the drawing has them, and what was not clear", () => {
    const text = narrative(reading({ partNumber: "BRKT-1", material: "AL 6061-T6", process: null, shape: block, unsure: ["The drill depth is not stated."] }), "b.png");
    expect(text).toBe("This is Car side mirror cover (BRKT-1). Material on the drawing: AL 6061-T6. Overall: Block 250 × 120 × 90 mm. Not clear to me: The drill depth is not stated.");
  });

  it("says when a file is not a part at all", () => {
    expect(narrative(reading({ isDrawing: false }), "cat.png")).toBe("cat.png is not a drawing or a picture of a manufactured part, so it is left out.");
  });
});

describe("the yearly quantity and the production life", () => {
  const job = plan([part({ processGroup: "Plastic Molding", shape: shell, grade: "ABS, General Purpose" })], { location: "India" });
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
  const brief = { annualVolume: 50_000, productionLifeYears: 5, location: "India", wallMm: 2, sizeMm: [250, 120, 90] as [number, number, number] };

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

  it("gives a stated size or wall as the answer to that question, and nothing for the other questions", () => {
    expect(statedAnswer("size", brief)).toBe("250 × 120 × 90 mm");
    expect(statedAnswer("wall", brief)).toBe("2 mm");
    expect(statedAnswer("grade", brief)).toBeNull();
    expect(statedAnswer("size", NO_BRIEF)).toBeNull();
    expect(statedAnswer("wall", undefined)).toBeNull();
  });
});
