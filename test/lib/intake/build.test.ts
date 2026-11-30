import { beforeEach, describe, expect, it, vi } from "vitest";

import { NO_BRIEF, type DrawingReading, type IntakePick, type IntakePickRequest } from "@/lib/api/drawing-readings";
import type { LookState } from "@/lib/api/look-models";
import { answerQuestion, askQuestion, createPlanned, decideModel, modelWaits, remakeModel, startBuild, stopBuild, type BuildDeps } from "@/lib/intake/build";
import type { Entry } from "@/lib/intake/conversation";
import { intakeDraft } from "@/lib/intake/draft";
import type { IntakePlan } from "@/lib/intake/plan";
import type { IntakeResult, Made } from "@/lib/intake/run";
import { workspaceParts } from "@/lib/workspace/workspace";

const file = (name: string) => new File(["x"], name);
/** A photo of a part: what it is and how it is made, but no size and no material. */
const photo: DrawingReading = {
  isDrawing: true, partName: "Car side mirror cover", partNumber: null, revision: null, material: null, units: null, quantity: null,
  process: { family: "plastic_molding", reason: "The form is a thin moulded cover." }, shape: null, holes: [], tightestToleranceMm: null,
  surfaceFinishRaUm: null, notes: [], unsure: [],
};
/** A dimensioned drawing that names its material. */
const drawing: DrawingReading = {
  ...photo, partName: "MOUNTING BRACKET", partNumber: "BRKT-100", material: "AL 6061-T6", quantity: 2,
  process: { family: "machining", reason: "Note 3 says MACHINE FROM PLATE." }, shape: { kind: "block", lengthMm: 120, widthMm: 60, heightMm: 12 },
};
const made: IntakeResult = { projectId: "P1", bomId: "B1", parts: [{ file: "a.png", itemId: "I1", costed: true, detail: "" }], cadImported: 0 };

function deps(over: Partial<BuildDeps> = {}) {
  const created: IntakePlan[] = [];
  const all: BuildDeps = {
    pick: () => Promise.resolve([]),                  // the model has nothing to suggest, unless a test says otherwise
    brief: () => Promise.resolve(NO_BRIEF),           // the person's words state nothing a cost needs, unless a test says otherwise
    title: () => Promise.resolve("Mirror Cover"),
    read: () => Promise.resolve(photo),
    groups: ["Die Casting", "Machining", "Plastic Molding", "Sand Casting", "Sheet Metal"], locations: ["India", "USA"],
    grades: group => Promise.resolve(group === "Machining" ? ["Aluminum, ANSI 6061", "Aluminum, ANSI 7050"] : ["ABS, General Purpose", "ABS, High Impact", "PC/ABS Blend"]),
    madeIn: "",
    create: (plan, _files, onEvent) => {
      created.push(plan);
      onEvent({ key: "project", title: `Project "${plan.projectName}"`, state: "running", detail: "Creating the project" });
      onEvent({ key: "project", title: `Project "${plan.projectName}"`, state: "done", detail: "Created" });
      return Promise.resolve(made);
    },
    ...over,
  };
  return { all, created };
}
const thread = () => intakeDraft.get().thread;
const kinds = () => thread().map(e => e.kind);
type QuestionEntry = Extract<Entry, { kind: "question" }>;
const questions = () => thread().filter((e): e is QuestionEntry => e.kind === "question");
const openQuestion = () => { const q = questions().find(e => e.answer === null); if (!q) throw new Error("no question is open"); return q; };
/** Skips the two questions about the whole job that follow the place (how many a year, for how long), for a test that is about something else. */
async function skipJob(all: BuildDeps): Promise<void> {
  for (const kind of ["volume", "life"] as const) {
    expect(openQuestion().question.need).toEqual({ kind, part: null });
    await answerQuestion(openQuestion().id, { action: "skip" }, all);
  }
}

describe("a build as a conversation", () => {
  beforeEach(() => { intakeDraft.clear(); });

  it("reads the picture, says what it saw, and asks for what a cost still needs, one thing at a time", async () => {
    const { all, created } = deps();
    intakeDraft.setNote("i want to build costing");
    intakeDraft.setFiles([file("mirror.png")]);
    await startBuild("i want to build costing", [file("mirror.png")], all);

    expect(kinds()).toEqual(["user", "step", "say", "question"]);
    expect(thread()[1]).toMatchObject({ title: "Reviewed mirror.png", state: "done" });
    expect(thread()[2]).toMatchObject({ text: expect.stringContaining("It gives no overall size.") as string });
    expect(intakeDraft.get()).toMatchObject({ note: "", files: [], working: false });
    expect(openQuestion().question).toMatchObject({ need: { kind: "size", part: "mirror.png" } });   // the process was clear from the picture
    expect(created).toHaveLength(0);

    expect(await answerQuestion(openQuestion().id, { action: "accept", value: "250 x 120 x 90" }, all)).toBeNull();
    expect(openQuestion().question).toMatchObject({ need: { kind: "wall", part: "mirror.png" }, text: "How thick is the wall of Car side mirror cover?" });   // moulded, and known only as a block
    expect(await answerQuestion(openQuestion().id, { action: "accept", value: "2.5" }, all)).toBeNull();
    expect(openQuestion().question).toMatchObject({ need: { kind: "grade" }, choices: ["ABS, General Purpose", "ABS, High Impact", "PC/ABS Blend"] });
    expect(await answerQuestion(openQuestion().id, { action: "accept", value: "abs" }, all)).toMatch(/^Several match "abs"/);
    expect(openQuestion().question.need.kind).toBe("grade");                                         // still open after an answer that cannot be used
    await answerQuestion(openQuestion().id, { action: "accept", value: "pc abs" }, all);
    expect(openQuestion().question.need).toEqual({ kind: "location", part: null });
    await answerQuestion(openQuestion().id, { action: "accept", value: "India" }, all);
    expect(created).toHaveLength(0);                  // a cost per part follows from how many are made and for how long: both are asked
    expect(openQuestion().question).toMatchObject({ need: { kind: "volume", part: null }, text: "How many are made in a year?", pick: null, options: [{ value: "1,000" }, { value: "10,000" }, { value: "50,000" }, { value: "100,000" }, { value: "500,000" }] });
    expect(await answerQuestion(openQuestion().id, { action: "accept", value: "plenty" }, all)).toMatch(/^Type how many are made in a year/);
    await answerQuestion(openQuestion().id, { action: "accept", value: "25k" }, all);
    expect(openQuestion().question).toMatchObject({ need: { kind: "life", part: null }, text: "For how many years are they made?" });
    await answerQuestion(openQuestion().id, { action: "accept", value: "5 years" }, all);

    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      projectName: "Mirror Cover", projectDescription: "i want to build costing", location: "India", annualVolume: 25_000, productionLifeYears: 5,
      parts: [{ name: "Car side mirror cover", processGroup: "Plastic Molding", grade: "PC/ABS Blend", shape: { kind: "shell", lengthMm: 250, widthMm: 120, heightMm: 90, wallMm: 2.5 } }],
    });
    expect(kinds().slice(-2)).toEqual(["step", "result"]);
    expect(questions().map(e => (e.answer?.action === "accept" ? e.answer.value : null))).toEqual(["Block 250 × 120 × 90 mm", "Hollow 250 × 120 × 90 mm, 2.5 mm wall", "PC/ABS Blend", "India", "25,000 a year", "5 years"]);
    expect(intakeDraft.get()).toMatchObject({ build: null, working: false });
  });

  it("asks only about the job (where, how many, how long) when the drawing gives everything else, offering the place of the last parts first", async () => {
    const { all, created } = deps({ read: () => Promise.resolve(drawing), madeIn: "USA" });
    await startBuild("", [file("a.png")], all);
    expect(kinds()).toEqual(["user", "step", "say", "say", "question"]);
    expect(thread()[3]).toMatchObject({ text: "Material for MOUNTING BRACKET: Aluminum, ANSI 6061, as the drawing says (AL 6061-T6)." });
    expect(openQuestion().question).toMatchObject({ need: { kind: "location", part: null }, pick: "USA", options: [{ value: "USA", why: "Where your last parts were made." }, { value: "India" }] });
    expect(created).toHaveLength(0);                  // the place is confirmed, never taken silently
    await answerQuestion(openQuestion().id, { action: "accept", value: "USA" }, all);
    await skipJob(all);
    expect(kinds().slice(-2)).toEqual(["step", "result"]);
    expect(created[0]).toMatchObject({ projectName: "Mirror Cover", location: "USA", annualVolume: null, productionLifeYears: null, parts: [{ grade: "Aluminum, ANSI 6061", processGroup: "Machining" }] });
  });

  it("offers the places as they come when no part was made before", async () => {
    const { all } = deps({ read: () => Promise.resolve(drawing) });
    await startBuild("", [file("a.png")], all);
    expect(openQuestion().question).toMatchObject({ need: { kind: "location" }, pick: null, options: [{ value: "India" }, { value: "USA" }] });
  });

  it("keeps the block when the part is said to be solid, or the hollow question is skipped, and goes on to the material", async () => {
    for (const given of [{ action: "accept", value: "Solid" }, { action: "skip" }] as const) {
      intakeDraft.clear();
      const { all } = deps();
      await startBuild("", [file("mirror.png")], all);
      await answerQuestion(openQuestion().id, { action: "accept", value: "250 x 120 x 90" }, all);
      expect(openQuestion().question.need.kind).toBe("wall");
      await answerQuestion(openQuestion().id, given, all);
      expect(openQuestion().question.need.kind).toBe("grade");
      expect(intakeDraft.get().build?.plan.parts[0]?.shape).toEqual({ kind: "block", lengthMm: 250, widthMm: 120, heightMm: 90 });
    }
  });

  it("offers the material the model suggests for a part whose drawing names none, chosen for the person to confirm", async () => {
    const asked: IntakePickRequest[] = [];
    const pick = (request: IntakePickRequest): Promise<IntakePick[]> => { asked.push(request); return Promise.resolve([{ choice: "ABS, High Impact", why: "Exterior trim takes knocks." }]); };
    const { all, created } = deps({ pick, madeIn: "USA" });
    await startBuild("a cover for a car mirror", [file("mirror.png")], all);
    await answerQuestion(openQuestion().id, { action: "accept", value: "250 x 120 x 90" }, all);
    await answerQuestion(openQuestion().id, { action: "accept", value: "2.5" }, all);

    expect(asked.filter(request => request.purpose === "material")).toEqual([{
      purpose: "material", choices: ["ABS, General Purpose", "ABS, High Impact", "PC/ABS Blend"],
      part: { name: "Car side mirror cover", processGroup: "Plastic Molding", materialRead: "", seen: "The form is a thin moulded cover.", note: "a cover for a car mirror" },
    }]);
    expect(openQuestion().question).toMatchObject({ need: { kind: "grade" }, pick: "ABS, High Impact", options: [{ value: "ABS, High Impact", why: "Suggested. Exterior trim takes knocks." }] });
    expect(thread().some(e => e.kind === "step" && e.title.includes("Looking for the likely material"))).toBe(false);   // the line goes once the question is there
    expect(created).toHaveLength(0);                                                                                // a suggestion is not an answer
    await answerQuestion(openQuestion().id, { action: "accept", value: "ABS, High Impact" }, all);
    await answerQuestion(openQuestion().id, { action: "accept", value: "USA" }, all);
    await skipJob(all);
    expect(created[0]?.parts[0]).toMatchObject({ grade: "ABS, High Impact" });
  });

  it("offers the wall the model suggests for a moulded part known only as a block, with the usual walls after it and Solid last", async () => {
    const asked: IntakePickRequest[] = [];
    const pick = (request: IntakePickRequest): Promise<IntakePick[]> => { asked.push(request); return Promise.resolve(request.purpose === "wall" ? [{ choice: "2.5 mm", why: "An exterior cover of this size." }] : []); };
    const { all } = deps({ pick });
    await startBuild("a cover for a car mirror", [file("mirror.png")], all);
    await answerQuestion(openQuestion().id, { action: "accept", value: "250 x 120 x 90" }, all);
    expect(asked.filter(request => request.purpose !== "size")).toEqual([{
      purpose: "wall", choices: ["1.5 mm", "2 mm", "2.5 mm", "3 mm", "4 mm", "Solid"],
      part: { name: "Car side mirror cover", processGroup: "Plastic Molding", materialRead: "", seen: "The form is a thin moulded cover.", note: "a cover for a car mirror", size: "250 × 120 × 90 mm" },
    }]);
    const wall = openQuestion().question;
    expect(wall.pick).toBe("2.5 mm");
    expect(wall.options.map(o => o.value)).toEqual(["2.5 mm", "1.5 mm", "2 mm", "3 mm", "Solid"]);   // five at most: the rest is typed
    expect(wall.options[0]).toEqual({ value: "2.5 mm", why: "Suggested. An exterior cover of this size." });
    await answerQuestion(openQuestion().id, { action: "accept", value: "2.5 mm" }, all);
    expect(intakeDraft.get().build?.plan.parts[0]?.shape).toEqual({ kind: "shell", lengthMm: 250, widthMm: 120, heightMm: 90, wallMm: 2.5 });
  });

  it("calls a part its picture left nameless what the chat is called, before it asks about it, and takes the process the person states", async () => {
    const asked: IntakePickRequest[] = [];
    const { all } = deps({
      pick: request => { asked.push(request); return Promise.resolve([]); },
      title: () => Promise.resolve("Gearbox Housing"),
      brief: () => Promise.resolve({ ...NO_BRIEF, process: "machining" }),
      read: () => Promise.resolve({ ...photo, partName: null, process: { family: "casting", reason: "The form is typical of a cast body." } }),
    });
    await startBuild("What will be the should cost for this part, and it's made up of machining?", [file("Pasted image 1.png")], all);
    const made = intakeDraft.get().build?.plan;
    expect(made).toMatchObject({ projectName: "Gearbox Housing", parts: [{ name: "Gearbox Housing", partNumber: "Gearbox Housing", processGroup: "Machining", processReason: "You wrote how it is made: Machining." }] });
    expect(thread().some(entry => entry.kind === "say" && entry.text === "From what you wrote: made by Machining.")).toBe(true);
    // The process is not asked: the first question is the size, of the part by its name.
    expect(openQuestion().question).toMatchObject({ need: { kind: "size" }, text: "What is the overall size of Gearbox Housing?" });
    expect(asked.some(request => request.purpose === "process")).toBe(false);
    expect(asked.find(request => request.purpose === "size")).toMatchObject({ part: { name: "Gearbox Housing", processGroup: "Machining" } });
  });

  it("names the project after the chat's title, never the prompt, and keeps the prompt as its description", async () => {
    const { all } = deps({ title: () => Promise.resolve("Gearbox Housing"), read: () => Promise.resolve({ ...photo, partName: null }) });
    await startBuild("Maintain the should-cost model for this part", [file("Pasted image 1.png")], all);
    expect(intakeDraft.get().build?.plan).toMatchObject({ projectName: "Gearbox Housing", projectDescription: "Maintain the should-cost model for this part", parts: [{ name: "Gearbox Housing" }] });
    intakeDraft.clear();
    await startBuild("What would this part cost?", [file("Pasted image 1.png")], all);
    expect(intakeDraft.get().build?.plan.projectName).toBe("Gearbox Housing");
    // With no title, the part's (or the file's) name stands in, not the prompt.
    intakeDraft.clear();
    const untitled = deps({ title: () => Promise.reject(new Error("no AI")) });
    await startBuild("Pump frame housings", [file("bracket.png")], untitled.all);
    expect(intakeDraft.get().build?.plan.projectName).not.toBe("Pump frame housings");
  });

  it("asks about a nameless part by its file when the chat cannot be named, as before", async () => {
    const { all } = deps({ title: () => Promise.reject(new Error("no AI")), read: () => Promise.resolve({ ...photo, partName: null }) });
    await startBuild("cost this", [file("Pasted image 1.png")], all);
    expect(intakeDraft.get().build?.plan.parts[0]).toMatchObject({ name: "Pasted image 1", partNumber: "Pasted image 1" });
  });

  it("tells the size suggestions the proportions that were seen, so a suggested size has the shape the model is built in", async () => {
    const asked: IntakePickRequest[] = [];
    const sketch = { solids: [
      { op: "add" as const, kind: "box" as const, axis: "z" as const, lo: [0, 0, 0] as [number, number, number], hi: [100, 62, 8] as [number, number, number], corner: 5, what: "base plate" },
      { op: "add" as const, kind: "cylinder" as const, axis: "z" as const, lo: [33, 14, 8] as [number, number, number], hi: [67, 48, 34] as [number, number, number], corner: 0, what: "boss" },
    ] };
    const { all } = deps({
      pick: request => { asked.push(request); return Promise.resolve([]); },
      read: () => Promise.resolve({ ...photo, partName: null, process: { family: "machining", reason: "A plate with a bored boss." }, sketch }),
    });
    await startBuild("cost this", [file("flange.png")], all);
    expect(asked.find(request => request.purpose === "size")).toMatchObject({ part: { seen: "A plate with a bored boss. Its overall proportions as seen (length : width : height) are about 100 : 62 : 34." } });
    expect(thread()[2]).toMatchObject({ kind: "say", text: expect.stringContaining("Seen in it: base plate, boss.") as string });
  });

  it("offers the sizes a part of this kind usually has, reasoned from what it is, with the likeliest recommended; a typed size still goes", async () => {
    const asked: IntakePickRequest[] = [];
    const pick = (request: IntakePickRequest): Promise<IntakePick[]> => {
      asked.push(request);
      return Promise.resolve(request.purpose === "size" ? [
        { choice: "250 × 120 × 90", why: "Typical for a mid-size car's mirror cover." }, { choice: "about hand sized", why: "Not a size." }, { choice: "220 × 110 × 80", why: "A compact car's." },
      ] : []);
    };
    const { all } = deps({ pick });
    await startBuild("a cover for a car mirror", [file("mirror.png")], all);
    expect(asked[0]).toEqual({ purpose: "size", choices: [], part: { name: "Car side mirror cover", processGroup: "Plastic Molding", materialRead: "", seen: "The form is a thin moulded cover.", note: "a cover for a car mirror" } });
    const size = openQuestion().question;
    expect(size.need.kind).toBe("size");
    // Only what reads as a size is offered, the likeliest first and recommended, each with what it was reasoned from.
    expect(size.options).toEqual([
      { value: "250 × 120 × 90 mm", why: "Suggested. Typical for a mid-size car's mirror cover." }, { value: "220 × 110 × 80 mm", why: "Suggested. A compact car's." },
    ]);
    expect(size.pick).toBe("250 × 120 × 90 mm");
    expect(size.hint).toMatch(/typical sizes for a part of this kind, reasoned from what it is, not measured: choose the closest, or type the real length × width × height in mm/);
    expect(thread().some(e => e.kind === "step" && e.title.startsWith("Looking at how large"))).toBe(false);     // the step is gone once the question is asked
    await answerQuestion(openQuestion().id, { action: "accept", value: "250 × 120 × 90 mm" }, all);
    expect(intakeDraft.get().build?.plan.parts[0]).toMatchObject({ shape: { kind: "block", lengthMm: 250, widthMm: 120, heightMm: 90 }, sizeAssumed: true });
  });

  it("asks for the size to be typed when no size is suggested, and a typed size is the person's own", async () => {
    const { all } = deps();
    await startBuild("", [file("mirror.png")], all);
    const size = openQuestion().question;
    expect(size.options).toEqual([]);
    expect(size.pick).toBeNull();
    expect(size.hint).toBe("The drawing gives no overall size. Type length × width × height in mm, for example 250 × 120 × 90; for a round part, ⌀40 × 120.");
    await answerQuestion(openQuestion().id, { action: "accept", value: "251 x 119 x 88" }, all);
    expect(intakeDraft.get().build?.plan.parts[0]).toMatchObject({ shape: { kind: "block", lengthMm: 251, widthMm: 119, heightMm: 88 }, sizeAssumed: false });
  });

  it("says plainly what Solid means when it is chosen for a moulded part", async () => {
    const { all } = deps();
    await startBuild("", [file("mirror.png")], all);
    await answerQuestion(openQuestion().id, { action: "accept", value: "250 x 120 x 90" }, all);
    await answerQuestion(openQuestion().id, { action: "accept", value: "Solid" }, all);
    expect(thread().find(e => e.kind === "say" && e.text.includes("solid"))).toMatchObject({
      text: "Car side mirror cover is costed as a solid 250 × 120 × 90 mm: all of it is material. If it is a cover or a housing, start a new chat and give its wall thickness.",
    });
    expect(openQuestion().question.need.kind).toBe("grade");
  });

  it("asks for the material with no suggestion when the model cannot be asked", async () => {
    const { all } = deps({ pick: () => Promise.reject(new Error("You have used your daily AI allowance.")) });
    await startBuild("", [file("mirror.png")], all);
    await answerQuestion(openQuestion().id, { action: "accept", value: "250 x 120 x 90" }, all);
    await answerQuestion(openQuestion().id, { action: "accept", value: "Solid" }, all);
    expect(openQuestion().question).toMatchObject({ need: { kind: "grade" }, pick: null, options: [] });
    expect(intakeDraft.get().working).toBe(false);
  });

  it("takes words that are no listed answer by spelling as the answer the model says they mean, and says what they were", async () => {
    const asked: IntakePickRequest[] = [];
    const pick = (request: IntakePickRequest): Promise<IntakePick[]> => {
      asked.push(request);
      return Promise.resolve(request.purpose === "answer" && request.said.includes("mould") ? [{ choice: "Plastic Molding", why: "Another spelling of molding." }] : []);
    };
    const { all } = deps({ pick, read: () => Promise.resolve({ ...photo, process: null }) });
    await startBuild("", [file("mirror.png")], all);
    const process = openQuestion();
    expect(process.question.need.kind).toBe("process");

    expect(await answerQuestion(process.id, { action: "accept", value: "by magic" }, all)).toBe('Nothing here is called "by magic".');   // the model names none: the question stays
    expect(openQuestion().id).toBe(process.id);
    expect(intakeDraft.get().working).toBe(false);

    expect(await answerQuestion(process.id, { action: "accept", value: " injection moulding " }, all)).toBeNull();
    // The last thing asked of the model about their words (the size question that follows asks it for likely sizes).
    expect(asked.filter(request => request.purpose === "answer").at(-1)).toEqual({ purpose: "answer", question: "Which process makes Car side mirror cover?", said: "injection moulding", choices: all.groups });
    expect(questions()[0]?.answer).toEqual({ action: "accept", value: 'Plastic Molding (from "injection moulding")' });
    expect(intakeDraft.get().build?.plan.parts[0]?.processGroup).toBe("Plastic Molding");
    expect(openQuestion().question.need.kind).toBe("size");
  });

  it("offers the answers the words could mean when the model names several, and leaves the question open", async () => {
    const family = [{ choice: "ABS, General Purpose", why: "The common ABS." }, { choice: "ABS, High Impact", why: "" }];
    const { all, created } = deps({ pick: request => Promise.resolve(request.purpose === "answer" ? family : []), madeIn: "USA" });
    await startBuild("", [file("mirror.png")], all);
    await answerQuestion(openQuestion().id, { action: "accept", value: "250 x 120 x 90" }, all);
    await answerQuestion(openQuestion().id, { action: "accept", value: "Solid" }, all);
    const material = openQuestion();
    expect(await answerQuestion(material.id, { action: "accept", value: "acrylonitrile" }, all)).toBe('"acrylonitrile" could be one of these. Choose one, or type more of the name.');
    expect(openQuestion()).toMatchObject({ id: material.id, question: {
      pick: null, options: [{ value: "ABS, General Purpose", why: "The common ABS." }, { value: "ABS, High Impact" }],
      hint: 'These are the answers "acrylonitrile" could mean. Choose one, or type more of the name.',
    } });
    expect(intakeDraft.get().working).toBe(false);
    await answerQuestion(material.id, { action: "accept", value: "ABS, High Impact" }, all);
    await answerQuestion(openQuestion().id, { action: "accept", value: "USA" }, all);
    await skipJob(all);
    expect(created[0]?.parts[0]).toMatchObject({ grade: "ABS, High Impact" });
  });

  it("does not ask the model about words a listed answer holds, a size or a wall", async () => {
    const pick = vi.fn((): Promise<IntakePick[]> => Promise.resolve([]));
    const { all } = deps({ pick });
    await startBuild("", [file("mirror.png")], all);
    expect(await answerQuestion(openQuestion().id, { action: "accept", value: "quite big" }, all)).toMatch(/does not read as a size/);
    await answerQuestion(openQuestion().id, { action: "accept", value: "250 x 120 x 90" }, all);
    expect(await answerQuestion(openQuestion().id, { action: "accept", value: "thin" }, all)).toMatch(/Type the wall thickness/);
    await answerQuestion(openQuestion().id, { action: "accept", value: "Solid" }, all);
    const before = pick.mock.calls.length;                                                           // the three suggestions: the size, the wall, then the material
    expect(before).toBe(3);
    expect(await answerQuestion(openQuestion().id, { action: "accept", value: "abs" }, all)).toMatch(/^Several match "abs"/);
    expect(pick).toHaveBeenCalledTimes(before);
  });

  it("stops at once while a picture is being read: nothing is created, and what the reader still returns is left out", async () => {
    let finish: (reading: DrawingReading) => void = () => undefined;
    const { all, created } = deps({ read: () => new Promise(resolve => { finish = resolve; }) });
    const building = startBuild("", [file("mirror.png"), file("b.png")], all);
    expect(intakeDraft.get().working).toBe(true);
    stopBuild();
    expect(kinds()).toEqual(["user", "step", "say"]);
    expect(thread()[1]).toMatchObject({ title: "Reading mirror.png", state: "failed", detail: "Stopped" });
    expect(thread()[2]).toMatchObject({ text: "Stopped. Nothing was created." });
    expect(intakeDraft.get()).toMatchObject({ working: false, stopping: false, build: null });

    finish(photo);                                    // the reading that was in flight comes back
    await building;
    expect(kinds()).toEqual(["user", "step", "say"]); // no second picture read, no question, nothing made
    expect(created).toHaveLength(0);
    stopBuild();                                      // nothing is busy: Stop does nothing
    expect(kinds()).toEqual(["user", "step", "say"]);
  });

  it("stops after the step in hand while parts are being created, keeps what was made, and says so", async () => {
    const making: { finish: (result: IntakeResult) => void; asksToStop: (() => boolean) | null } = { finish: () => undefined, asksToStop: null };
    const { all } = deps({
      read: () => Promise.resolve(drawing), madeIn: "USA",
      create: (_plan, _files, _onEvent, stopped) => { making.asksToStop = stopped; return new Promise(resolve => { making.finish = resolve; }); },
    });
    await startBuild("", [file("a.png")], all);
    await answerQuestion(openQuestion().id, { action: "accept", value: "USA" }, all);
    await answerQuestion(openQuestion().id, { action: "skip" }, all);
    const building = answerQuestion(openQuestion().id, { action: "skip" }, all);   // the last question: then it creates
    await vi.waitFor(() => { expect(making.asksToStop).not.toBeNull(); });       // creating has begun
    expect(making.asksToStop?.()).toBe(false);
    stopBuild();
    expect(intakeDraft.get()).toMatchObject({ working: true, stopping: true });   // still busy: the step in hand is finished first
    expect(making.asksToStop?.()).toBe(true);
    expect(thread().some(e => e.kind === "say" && e.text.startsWith("Stopped"))).toBe(false);

    making.finish({ ...made, parts: [{ file: "a.png", itemId: "I1", costed: false, detail: "Stopped before it was costed." }], stopped: true });
    await building;
    expect(kinds().slice(-2)).toEqual(["result", "say"]);
    expect(thread().at(-1)).toMatchObject({ text: "Stopped. What was made so far is kept." });
    expect(intakeDraft.get()).toMatchObject({ working: false, stopping: false, build: null });
  });

  it("stops while the model is asked what typed words mean, and its late answer changes nothing", async () => {
    let finish: (picks: IntakePick[]) => void = () => undefined;
    const pick = (request: IntakePickRequest): Promise<IntakePick[]> => (request.purpose === "answer" ? new Promise(resolve => { finish = resolve; }) : Promise.resolve([]));
    const { all } = deps({ pick, read: () => Promise.resolve({ ...photo, process: null }) });
    await startBuild("", [file("mirror.png")], all);
    const answering = answerQuestion(openQuestion().id, { action: "accept", value: "injection moulding" }, all);
    expect(intakeDraft.get().working).toBe(true);
    stopBuild();
    finish([{ choice: "Plastic Molding", why: "Another spelling." }]);
    expect(await answering).toBeNull();
    expect(thread().at(-1)).toMatchObject({ kind: "say", text: "Stopped. Nothing was created." });
    expect(intakeDraft.get()).toMatchObject({ working: false, build: null });
  });

  it("creates a part without a cost when its question is skipped, and asks nothing more about it", async () => {
    const { all, created } = deps();
    await startBuild("", [file("mirror.png")], all);
    await answerQuestion(openQuestion().id, { action: "skip" }, all);
    expect(created).toHaveLength(1);
    expect(created[0]?.parts[0]).toMatchObject({ shape: null, grade: null });
    expect(questions()).toHaveLength(1);
  });

  it("asks which process when the picture does not settle it, offering the family it points to", async () => {
    const { all } = deps({ read: () => Promise.resolve({ ...photo, process: { family: "casting", reason: "A cast housing." } }) });
    await startBuild("", [file("housing.png")], all);
    expect(openQuestion().question).toMatchObject({ need: { kind: "process" }, pick: null, options: [{ value: "Die Casting" }, { value: "Sand Casting" }] });
    await answerQuestion(openQuestion().id, { action: "accept", value: "Die Casting" }, all);
    expect(openQuestion().question.need.kind).toBe("size");
  });

  it("says so when a file cannot be read or is not a part, and creates nothing from nothing", async () => {
    const failing = deps({ read: () => Promise.reject(new Error("You have used your daily AI allowance.")) });
    await startBuild("", [file("a.png")], failing.all);
    expect(thread()[1]).toMatchObject({ title: "Could not read a.png", state: "failed", detail: "You have used your daily AI allowance." });
    expect(thread().at(-1)).toMatchObject({ kind: "say", text: "Nothing here can be made into a part, so nothing was created." });
    expect(failing.created).toHaveLength(0);
    expect(intakeDraft.get().working).toBe(false);

    intakeDraft.clear();
    const cat = deps({ read: () => Promise.resolve({ ...photo, isDrawing: false }) });
    await startBuild("", [file("cat.png")], cat.all);
    expect(thread().some(e => e.kind === "say" && e.text.includes("is not a drawing or a picture of a manufactured part"))).toBe(true);
    expect(cat.created).toHaveLength(0);
  });

  it("imports CAD files as they are, with no question", async () => {
    const { all, created } = deps();
    await startBuild("Pump frame", [file("frame.step")], all);
    expect(created[0]).toMatchObject({ projectName: "Mirror Cover", projectDescription: "Pump frame", bomName: "Imported parts", parts: [], cadFiles: ["frame.step"] });
  });

  it("says why when creating stops", async () => {
    const { all } = deps({ read: () => Promise.resolve(drawing), madeIn: "USA", create: () => Promise.reject(new Error("The project could not be created.")) });
    await startBuild("", [file("a.png")], all);
    await answerQuestion(openQuestion().id, { action: "accept", value: "USA" }, all);
    await skipJob(all);
    expect(thread().at(-1)).toMatchObject({ kind: "say", text: "Stopped: The project could not be created." });
    expect(intakeDraft.get()).toMatchObject({ build: null, working: false });
  });
});

describe("what a build reasons out before it asks", () => {
  beforeEach(() => { intakeDraft.clear(); });

  it("takes what the person's own words state (place, quantity, life, size, wall) and says so, asking only for the rest", async () => {
    const said: { said: string; places: string[] }[] = [];
    const { all, created } = deps({
      brief: (words, places) => { said.push({ said: words, places }); return Promise.resolve({ annualVolume: 50_000, productionLifeYears: 5, location: "India", wallMm: 2, sizeMm: [250, 120, 90] }); },
    });
    await startBuild("mirror cover 250x120x90, 2 mm wall, 50k a year for 5 years in India", [file("mirror.png")], all);

    expect(said).toEqual([{ said: "mirror cover 250x120x90, 2 mm wall, 50k a year for 5 years in India", places: ["India", "USA"] }]);
    const told = thread().filter(e => e.kind === "say").map(e => e.text);
    expect(told).toContain("From what you wrote: made in India, 50,000 a year, made for 5 years.");
    expect(told).toContain("Size of Car side mirror cover: Block 250 × 120 × 90 mm, as you wrote.");
    expect(told).toContain("Wall of Car side mirror cover: Hollow 250 × 120 × 90 mm, 2 mm wall, as you wrote.");
    expect(thread().some(e => e.kind === "step" && e.title === "Reading what you wrote")).toBe(false);   // the line goes once it is read
    expect(questions().map(e => e.question.need.kind)).toEqual(["grade"]);                                // the only thing the words do not say
    await answerQuestion(openQuestion().id, { action: "accept", value: "PC/ABS Blend" }, all);
    expect(questions()).toHaveLength(1);
    expect(created[0]).toMatchObject({
      location: "India", annualVolume: 50_000, productionLifeYears: 5,
      parts: [{ grade: "PC/ABS Blend", shape: { kind: "shell", lengthMm: 250, widthMm: 120, heightMm: 90, wallMm: 2 } }],
    });
  });

  it("does not read the words when there are none, and asks everything when they cannot be read", async () => {
    const brief = vi.fn(() => Promise.reject(new Error("AI is off")));
    const { all } = deps({ brief });
    await startBuild("", [file("mirror.png")], all);
    expect(brief).not.toHaveBeenCalled();
    intakeDraft.clear();
    await startBuild("a cover", [file("mirror.png")], all);
    expect(brief).toHaveBeenCalledTimes(1);
    expect(openQuestion().question.need.kind).toBe("size");
    expect(thread().some(e => e.kind === "say" && e.text.startsWith("From what you wrote"))).toBe(false);
  });

  it("asks a stated wall as a question when it leaves nothing hollow, and takes no stated size when there are several parts", async () => {
    const thick = deps({ brief: () => Promise.resolve({ ...NO_BRIEF, wallMm: 80, sizeMm: [250, 120, 90] }) });
    await startBuild("a cover, 80 mm wall", [file("mirror.png")], thick.all);
    expect(openQuestion().question.need.kind).toBe("wall");
    intakeDraft.clear();
    const two = deps({ brief: () => Promise.resolve({ ...NO_BRIEF, sizeMm: [250, 120, 90] }) });
    await startBuild("two covers 250x120x90", [file("left.png"), file("right.png")], two.all);
    expect(openQuestion().question.need).toEqual({ kind: "size", part: "left.png" });
  });

  it("offers the processes, the yearly quantities and the production lives the model reasons out for the part, the likeliest recommended", async () => {
    const asked: IntakePickRequest[] = [];
    const picks: Partial<Record<IntakePickRequest["purpose"], IntakePick[]>> = {
      process: [{ choice: "Plastic Molding", why: "A thin cover made in numbers." }, { choice: "Machining", why: "For a few prototypes." }],
      volume: [{ choice: "100,000", why: "An exterior car part." }, { choice: "50,000", why: "A smaller model." }],
      life: [{ choice: "5 years", why: "A car model's run." }],
    };
    const { all, created } = deps({
      read: () => Promise.resolve({ ...photo, process: null }), madeIn: "India",
      pick: request => { asked.push(request); return Promise.resolve(picks[request.purpose] ?? []); },
    });
    await startBuild("cover for a car mirror", [file("mirror.png")], all);

    expect(asked[0]).toEqual({
      purpose: "process", choices: ["Die Casting", "Machining", "Plastic Molding", "Sand Casting", "Sheet Metal"],
      part: { name: "Car side mirror cover", processGroup: "", materialRead: "", seen: "", note: "cover for a car mirror", size: "" },
    });
    expect(openQuestion().question).toMatchObject({
      need: { kind: "process" }, pick: "Plastic Molding",
      options: [{ value: "Plastic Molding", why: "A thin cover made in numbers." }, { value: "Machining", why: "For a few prototypes." }],
    });
    await answerQuestion(openQuestion().id, { action: "accept", value: "Plastic Molding" }, all);
    await answerQuestion(openQuestion().id, { action: "accept", value: "250 x 120 x 90" }, all);
    await answerQuestion(openQuestion().id, { action: "accept", value: "2.5" }, all);
    await answerQuestion(openQuestion().id, { action: "accept", value: "PC/ABS Blend" }, all);
    await answerQuestion(openQuestion().id, { action: "accept", value: "India" }, all);

    expect(asked.at(-1)).toMatchObject({ purpose: "volume", choices: ["1", "10", "100", "500", "1,000", "5,000", "10,000", "50,000", "100,000", "500,000", "1,000,000"],
      part: { name: "Car side mirror cover", processGroup: "Plastic Molding", seen: "Material: PC/ABS Blend. Made in India.", note: "cover for a car mirror", size: "Hollow 250 × 120 × 90 mm, 2.5 mm wall" } });
    expect(openQuestion().question).toMatchObject({ need: { kind: "volume" }, pick: "100,000", options: [{ value: "100,000", why: "An exterior car part." }, { value: "50,000", why: "A smaller model." }] });
    await answerQuestion(openQuestion().id, { action: "accept", value: "100,000" }, all);
    expect(asked.at(-1)).toMatchObject({ purpose: "life", choices: ["1 year", "2 years", "3 years", "5 years", "7 years", "10 years"], part: { seen: "Material: PC/ABS Blend. Made in India. 100,000 are made a year." } });
    expect(openQuestion().question).toMatchObject({ need: { kind: "life" }, pick: "5 years", options: [{ value: "5 years", why: "A car model's run." }] });
    expect(thread().some(e => e.kind === "step" && e.title.startsWith("Looking"))).toBe(false);          // each line goes once its question is there
    expect(created).toHaveLength(0);                                                                      // a suggestion is not an answer
    await answerQuestion(openQuestion().id, { action: "accept", value: "5 years" }, all);
    expect(created[0]).toMatchObject({ annualVolume: 100_000, productionLifeYears: 5 });
  });
});

describe("Plan: the same questions, and nothing created until the plan is checked", () => {
  beforeEach(() => { intakeDraft.clear(); });

  it("asks what a cost needs, then holds the plan for the person to check, correct and create", async () => {
    const { all, created } = deps({ read: () => Promise.resolve(drawing), madeIn: "USA" });
    await startBuild("", [file("a.png")], all, "plan");
    expect(intakeDraft.get().build?.review).toBe("asking");
    await createPlanned(all);                         // not yet: questions are open
    expect(created).toHaveLength(0);
    await answerQuestion(openQuestion().id, { action: "accept", value: "USA" }, all);
    await skipJob(all);

    expect(created).toHaveLength(0);
    expect(intakeDraft.get()).toMatchObject({ working: false, build: { review: "ready", plan: { location: "USA", parts: [{ grade: "Aluminum, ANSI 6061" }] } } });
    expect(thread().at(-1)).toMatchObject({ kind: "say", text: "The plan is below. Check it and correct what is wrong: nothing is created until you click Create project." });

    const build = intakeDraft.get().build;
    if (!build) throw new Error("the plan is gone");
    intakeDraft.setBuild({ ...build, plan: { ...build.plan, projectName: "Bracket job", annualVolume: 2000 } });   // the person's corrections
    await createPlanned(all);
    expect(created).toEqual([expect.objectContaining({ projectName: "Bracket job", annualVolume: 2000, location: "USA" })]);
    expect(kinds().slice(-2)).toEqual(["step", "result"]);
    expect(intakeDraft.get()).toMatchObject({ build: null, working: false });
    await createPlanned(all);                         // made once
    expect(created).toHaveLength(1);
  });

  it("shows the plan at once when only CAD files were sent: there is nothing to ask", async () => {
    const { all, created } = deps();
    await startBuild("Pump frame", [file("frame.step")], all, "plan");
    expect(questions()).toHaveLength(0);
    expect(intakeDraft.get().build).toMatchObject({ review: "ready", plan: { cadFiles: ["frame.step"], parts: [] } });
    expect(created).toHaveLength(0);
  });
});

describe("a question in the conversation", () => {
  beforeEach(() => { intakeDraft.clear(); });

  it("shows the question with its picture, then the answer in its place", async () => {
    const ask = vi.fn(() => Promise.resolve({ answer: "It is a machined bracket.", lookups: [] }));
    intakeDraft.setNote("What is this part?");
    await askQuestion("What is this part?", file("a.png"), ask);
    expect(ask).toHaveBeenCalledWith("What is this part?", expect.any(File));
    expect(thread()).toMatchObject([{ kind: "user", text: "What is this part?" }, { kind: "say", text: "It is a machined bracket." }]);
    expect(intakeDraft.get()).toMatchObject({ note: "", working: false });
  });

  it("shows what was looked up in the Master Data, one line each, above the answer", async () => {
    const lookups = ['Raw Materials: "ABS", 3 of 31 records', 'HR Rates: "injection" in India, 2 records'];
    await askQuestion("What does ABS cost, and an injection machine per hour in India?", undefined, () => Promise.resolve({ answer: "Generic ABS is stored at 2.31 USD per kg.", lookups }));
    expect(thread().slice(1)).toMatchObject([
      { kind: "step", state: "done", title: 'Looked up Raw Materials: "ABS", 3 of 31 records' },
      { kind: "step", state: "done", title: 'Looked up HR Rates: "injection" in India, 2 records' },
      { kind: "say", text: "Generic ABS is stored at 2.31 USD per kg." },
    ]);
  });

  it("stops waiting for an answer: the answer that comes later is left out", async () => {
    let finish: (answer: { answer: string; lookups: string[] }) => void = () => undefined;
    const asking = askQuestion("Which process fits?", undefined, () => new Promise(resolve => { finish = resolve; }));
    stopBuild();
    finish({ answer: "Machining.", lookups: [] });
    await asking;
    expect(kinds()).toEqual(["user", "step", "say"]);
    expect(thread()[1]).toMatchObject({ title: "Answering", state: "failed", detail: "Stopped" });
    expect(thread()[2]).toMatchObject({ text: "Stopped. Nothing was created." });
    expect(intakeDraft.get().working).toBe(false);
  });

  it("says why when the question cannot be answered", async () => {
    await askQuestion("And in steel?", undefined, () => Promise.reject(new Error("AI features are switched off by the operator.")));
    expect(thread().at(-1)).toMatchObject({ kind: "step", title: "Could not answer", state: "failed", detail: "AI features are switched off by the operator." });
  });
});


describe("a drawing sent with the STEP of the same part", () => {
  beforeEach(() => { intakeDraft.clear(); });
  const both = () => [file("mirror.png"), file("Car side mirror cover.step")];
  const says = (start: string) => thread().some(e => e.kind === "say" && e.text.startsWith(start));

  it("is one part with that STEP as its model: it is said, neither its size nor its wall is asked, and the STEP is not imported", async () => {
    const asked: string[] = [];
    const { all, created } = deps({ onePartStep: f => { asked.push(f.name); return Promise.resolve(true); } });
    await startBuild("cost this cover", both(), all);
    expect(asked).toEqual(["Car side mirror cover.step"]);
    expect(says("Car side mirror cover.step is the 3D model of Car side mirror cover: the part is analysed and costed from it, and mirror.png is kept with it as its drawing. Nothing is built from the drawing.")).toBe(true);
    // the photo gives no size and the part is moulded: with no model both would be asked (the test above); here its material is next
    expect(openQuestion().question.need).toEqual({ kind: "grade", part: "mirror.png" });
    await answerQuestion(openQuestion().id, { action: "accept", value: "pc abs" }, all);
    await answerQuestion(openQuestion().id, { action: "accept", value: "India" }, all);
    await skipJob(all);
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ cadFiles: [], parts: [{ file: "mirror.png", model: "Car side mirror cover.step", processGroup: "Plastic Molding", grade: "PC/ABS Blend", shape: null }] });
    expect(questions().map(e => e.question.need.kind)).toEqual(["grade", "location", "volume", "life"]);
  });

  it("asks how the part is made, with the likely answers, when the drawing does not say, and then costs it from the model", async () => {
    const { all, created } = deps({
      onePartStep: () => Promise.resolve(true), read: () => Promise.resolve({ ...photo, process: null }),
      pick: request => Promise.resolve(request.purpose === "process" ? [{ choice: "Plastic Molding", why: "A thin cover with ribs and bosses is moulded." }] : []),
    });
    await startBuild("cost this cover", both(), all);
    // the recommended answer, with the reason for it, is the first one offered
    expect(openQuestion().question).toMatchObject({ need: { kind: "process", part: "mirror.png" }, pick: "Plastic Molding" });
    expect(openQuestion().question.options[0]).toMatchObject({ value: "Plastic Molding" });
    await answerQuestion(openQuestion().id, { action: "accept", value: "Plastic Molding" }, all);
    expect(openQuestion().question.need.kind).toBe("grade");
    await answerQuestion(openQuestion().id, { action: "accept", value: "pc abs" }, all);
    await answerQuestion(openQuestion().id, { action: "accept", value: "India" }, all);
    await skipJob(all);
    expect(created[0]?.parts[0]).toMatchObject({ model: "Car side mirror cover.step", processGroup: "Plastic Molding", grade: "PC/ABS Blend" });
  });

  it("makes a STEP no drawing is of a part of its own, asks its process and material, and costs it from its model with no drawing", async () => {
    const { all, created } = deps({ onePartStep: () => Promise.resolve(true) });
    await startBuild("cost these", [file("mirror.png"), file("Car side mirror cover.step"), file("Hinge bracket.step")], all);
    expect(says("Hinge bracket.step has no drawing of its own: it is a part of its own, Hinge bracket, analysed and costed from its 3D model.")).toBe(true);
    const need = () => openQuestion().question.need;
    expect(need()).toEqual({ kind: "grade", part: "mirror.png" });
    await answerQuestion(openQuestion().id, { action: "accept", value: "pc abs" }, all);
    // the bracket's process is asked (no drawing says it); its size and wall are never asked: they are in its model
    expect(need()).toEqual({ kind: "process", part: "Hinge bracket.step" });
    await answerQuestion(openQuestion().id, { action: "accept", value: "Machining" }, all);
    expect(need()).toEqual({ kind: "grade", part: "Hinge bracket.step" });
    await answerQuestion(openQuestion().id, { action: "accept", value: "6061" }, all);
    await answerQuestion(openQuestion().id, { action: "accept", value: "India" }, all);
    await skipJob(all);
    expect(created[0]).toMatchObject({ cadFiles: [], parts: [{ file: "mirror.png", model: "Car side mirror cover.step" }, { file: "Hinge bracket.step", model: "Hinge bracket.step", name: "Hinge bracket", processGroup: "Machining", grade: "Aluminum, ANSI 6061" }] });
  });

  it("leaves an assembly's STEP to the import, and a page that cannot tell pairs nothing: the drawing is then built from what it states, as before", async () => {
    for (const onePartStep of [() => Promise.resolve(false), () => Promise.reject(new Error("unreadable")), undefined]) {
      intakeDraft.clear();
      const { all, created } = deps({ onePartStep });
      await startBuild("cost this cover", both(), all);
      expect(says("Car side mirror cover.step is the 3D model")).toBe(false);
      expect(openQuestion().question.need).toEqual({ kind: "size", part: "mirror.png" });
      await answerQuestion(openQuestion().id, { action: "skip" }, all);
      expect(created[0]).toMatchObject({ cadFiles: ["Car side mirror cover.step"] });
      expect(created[0]?.parts[0]).not.toHaveProperty("model");
    }
  });
});

describe("a build of a picture shows the part's 3D model first", () => {
  beforeEach(() => { intakeDraft.clear(); });

  type ModelEntry = Extract<Entry, { kind: "model" }>;
  const models = () => thread().filter((e): e is ModelEntry => e.kind === "model");
  const READY: LookState = { enabled: true, picture: true, attempt: null, look: { id: "L1", url: "https://files/l1.glb", createdAt: "2026-11-30T08:00:00.000Z", model: "Hunyuan3D-2", stale: false } };
  const MAKING: LookState = { enabled: true, picture: true, look: null, attempt: { id: "L1", status: "generating", createdAt: "2026-11-30T08:00:00.000Z", failure: null } };
  const OFF: LookState = { enabled: false, picture: true, look: null, attempt: null };

  /** The usual server, with the calls that make the parts first: `looks` is what is told of the part's 3D model, asking after asking. */
  function first(looks: (LookState | null)[], over: Partial<BuildDeps> = {}) {
    const calls: string[] = [];
    const firstMade: Made = { projectId: "P1", bomId: "B1", items: { "bracket.png": "I1" }, approved: [] };
    const carried: (Made | undefined)[] = [];
    let asked = 0;
    const base = deps({
      read: () => Promise.resolve(drawing),
      begin: (plan, _files, onEvent) => {
        calls.push(`begin ${plan.projectName}`);
        onEvent({ key: "project", title: `Project "${plan.projectName}"`, state: "done", detail: "Created" });
        onEvent({ key: "part:bracket.png", title: "MOUNTING BRACKET", state: "running", detail: "Created. Its cost follows your answers." });
        return Promise.resolve(firstMade);
      },
      models: () => Promise.resolve(true),
      look: () => Promise.resolve(looks[Math.min(asked++, looks.length - 1)] ?? null),
      makeLook: itemId => { calls.push(`again ${itemId}`); return Promise.resolve(null); },
      pause: () => Promise.resolve(),
      create: (plan, _files, onEvent, _stopped, madeFirst) => {
        carried.push(madeFirst);
        onEvent({ key: "part:bracket.png", title: plan.parts[0]?.name ?? "", state: "done", detail: "Costed from your approved 3D model." });
        return Promise.resolve({ projectId: "P1", bomId: "B1", cadImported: 0, parts: [{ file: "bracket.png", itemId: "I1", costed: true, detail: "" }] });
      },
      ...over,
    });
    return { all: base.all, calls, carried, asks: () => asked };
  }
  const start = (all: BuildDeps) => startBuild("Pump frame brackets", [file("bracket.png")], all);

  it("makes the project and the part at once, shows the model as it is made, and waits for the person's word before it asks anything", async () => {
    const { all, calls, asks } = first([MAKING, MAKING, READY]);
    await start(all);
    expect(calls).toEqual(["begin Mirror Cover"]);
    expect(asks()).toBe(3);                                                              // asked after until it was ready
    expect(models()).toEqual([{ kind: "model", id: expect.any(Number) as number, itemId: "I1", projectId: "P1", bomId: "B1", file: "bracket.png", name: "MOUNTING BRACKET", state: "ready" }]);
    expect(questions()).toEqual([]);                                                     // nothing is asked before the model
    expect(thread().at(-1)).toMatchObject({ kind: "say", text: expect.stringContaining("Your 3D model is ready.") as string });
    expect(intakeDraft.get().working).toBe(false);
    expect(modelWaits(thread())).toBe(true);
    // the part stands beside the chat from now on, with no cost yet
    expect(workspaceParts(thread())).toEqual([{ itemId: "I1", projectId: "P1", bomId: "B1", file: "bracket.png", costed: false, detail: "" }]);
    // its creation is told as done, not as still running
    expect(thread().find(e => e.kind === "step" && e.key.endsWith(":part:bracket.png"))).toMatchObject({ state: "done", detail: "Created. Its cost follows your answers." });
  });

  it("asks again when the model's state cannot be read, and stops waiting after a few readings in a row that fail", async () => {
    const once = first([null, null, READY]);
    await start(once.all);
    expect(models().at(0)?.state).toBe("ready");                                         // two readings failed, the third told
    intakeDraft.clear();
    const never = first([null]);
    await start(never.all);
    expect(never.asks()).toBe(3);
    expect(models()).toMatchObject([{ state: "failed", failure: "The 3D model could not be read just now. It shows in the preview when it is ready." }]);
    expect(openQuestion().question.need).toEqual({ kind: "location", part: null });      // nothing waits on it: the questions follow
  });

  it("asks the questions once the model is used, then costs the same part, from the model", async () => {
    const { all, carried } = first([READY]);
    await start(all);
    const [model] = models();
    await decideModel(model?.id ?? -1, true, all);
    expect(models().at(0)?.state).toBe("used");
    expect(modelWaits(thread())).toBe(false);
    expect(openQuestion().question.need).toEqual({ kind: "location", part: null });      // now the questions for the cost
    await answerQuestion(openQuestion().id, { action: "accept", value: "India" }, all);
    await skipJob(all);
    expect(carried).toEqual([{ projectId: "P1", bomId: "B1", items: { "bracket.png": "I1" }, approved: ["bracket.png"] }]);
    // the part's costing is told in a line of its own at the end, below the questions; the line of its creation now says only that
    const lines = thread().filter(e => e.kind === "step" && e.key.endsWith(":part:bracket.png"));
    expect(lines).toMatchObject([{ state: "done", detail: "Created" }, { state: "done", detail: "Costed from your approved 3D model." }]);
    const kinds = thread().map(e => e.kind);
    expect(kinds.lastIndexOf("step")).toBeGreaterThan(kinds.lastIndexOf("question"));
    expect(workspaceParts(thread())).toEqual([{ itemId: "I1", projectId: "P1", bomId: "B1", file: "bracket.png", costed: true, detail: "" }]);
    expect(intakeDraft.get().build).toBeNull();
  });

  it("goes on without the model when the person says so: it stays shown and is not what the part is costed from", async () => {
    const { all, carried } = first([READY]);
    await start(all);
    await decideModel(models().at(0)?.id ?? -1, false, all);
    expect(models().at(0)?.state).toBe("unused");
    await answerQuestion(openQuestion().id, { action: "accept", value: "India" }, all);
    await skipJob(all);
    expect(carried.at(0)?.approved).toEqual([]);
  });

  it("has the model made again on request, and waits for the person's word on the new one", async () => {
    const { all, calls } = first([READY, MAKING, { ...READY, attempt: MAKING.attempt }, READY]);
    await start(all);
    const id = models().at(0)?.id ?? -1;
    await remakeModel(id, all);
    expect(calls).toEqual(["begin Mirror Cover", "again I1"]);
    expect(models().at(0)?.state).toBe("ready");                                         // the earlier model was not taken for the new one
    expect(questions()).toEqual([]);
    expect(intakeDraft.get().working).toBe(false);
    await decideModel(id, true, all);
    expect(openQuestion().question.need).toEqual({ kind: "location", part: null });
  });

  it("makes nothing first where the server has no generator, or does not say: the questions come first and everything is created after them", async () => {
    for (const can of [() => Promise.resolve(false), () => Promise.reject(new Error("no answer")), undefined]) {
      intakeDraft.clear();
      const { all, calls, carried } = first([READY], { models: can });
      await start(all);
      expect(calls).toEqual([]);                                                         // no project, no part, no model asked for
      expect(models()).toEqual([]);
      expect(thread().some(e => e.kind === "step" && e.key.startsWith("make:"))).toBe(false);
      expect(openQuestion().question.need).toEqual({ kind: "location", part: null });
      await answerQuestion(openQuestion().id, { action: "accept", value: "India" }, all);
      await skipJob(all);
      expect(carried).toEqual([undefined]);                                              // created whole, after the questions
    }
  });

  it("says nothing of a model when the generator was switched off meanwhile, and asks its questions for the part it already made", async () => {
    const { all, carried } = first([OFF]);
    await start(all);
    expect(models()).toEqual([]);
    expect(thread().some(e => e.kind === "say" && e.text.includes("3D model"))).toBe(false);
    expect(openQuestion().question.need).toEqual({ kind: "location", part: null });
    await answerQuestion(openQuestion().id, { action: "accept", value: "India" }, all);
    await skipJob(all);
    expect(carried.at(0)).toMatchObject({ projectId: "P1", items: { "bracket.png": "I1" }, approved: [] });
  });

  it("goes on to the questions when the model fails, and leaves its card to say why and to try again", async () => {
    const failed: LookState = { enabled: true, picture: true, look: null, attempt: { id: "L1", status: "failed", createdAt: "", failure: "The 3D generator is not running just now. Try again in a moment." } };
    const { all } = first([failed]);
    await start(all);
    expect(models().at(0)).toMatchObject({ state: "failed", failure: "The 3D generator is not running just now. Try again in a moment." });
    expect(modelWaits(thread())).toBe(false);
    expect(openQuestion().question.need).toEqual({ kind: "location", part: null });
  });

  it("creates everything after the questions, as before, when the project cannot be created first", async () => {
    const { all, carried } = first([READY], { begin: () => Promise.reject(new Error("The database is away")) });
    await start(all);
    expect(models()).toEqual([]);
    await answerQuestion(openQuestion().id, { action: "accept", value: "India" }, all);
    await skipJob(all);
    expect(carried).toEqual([undefined]);
  });

  it("keeps the build of a line drawing saved as a picture as it was: nothing is made first, and no model is made of it", async () => {
    const { all, calls } = first([READY], { read: () => Promise.resolve({ ...drawing, shows: "line_drawing" as const }) });
    await start(all);
    expect(calls).toEqual([]);
    expect(models()).toEqual([]);
    expect(openQuestion().question.need).toEqual({ kind: "location", part: null });
    // a shaded picture of the part is what has its model made first
    intakeDraft.clear();
    const shaded = first([READY], { read: () => Promise.resolve({ ...drawing, shows: "shaded_picture" as const }) });
    await start(shaded.all);
    expect(shaded.calls).toEqual(["begin Mirror Cover"]);
    expect(models().at(0)?.state).toBe("ready");
  });

  it("keeps a drawing's build as it was: a PDF has no model to show first", async () => {
    const { all, calls } = first([READY]);
    await startBuild("Pump frame brackets", [file("bracket.pdf")], all);
    expect(calls).toEqual([]);
    expect(models()).toEqual([]);
    expect(openQuestion().question.need).toEqual({ kind: "location", part: null });
  });

  it("keeps what was made when the person stops while the model is awaited, and says so", async () => {
    let stop = (): void => undefined;
    const { all } = first([MAKING], { pause: () => { stop(); return Promise.resolve(); } });
    stop = () => { stopBuild(); };
    await start(all);
    expect(thread().at(-1)).toMatchObject({ kind: "say", text: "Stopped. The project and its parts stay as they are, with no cost." });
    expect(models().at(0)?.state).toBe("unused");
    expect(workspaceParts(thread())).toEqual([{ itemId: "I1", projectId: "P1", bomId: "B1", file: "bracket.png", costed: false, detail: "Stopped before it was costed." }]);
    expect(intakeDraft.get()).toMatchObject({ working: false, build: null });
  });

  it("plans as before in Plan mode: nothing is made before the plan is checked", async () => {
    const { all, calls } = first([READY]);
    await startBuild("Pump frame brackets", [file("bracket.png")], all, "plan");
    expect(calls).toEqual([]);
    expect(models()).toEqual([]);
  });
});
