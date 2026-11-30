import { describe, expect, it } from "vitest";

import type { IntakePlan, PlanPart } from "@/lib/intake/plan";
import { beginIntake, bomPath, fromPicture, partPath, runIntake, stepFile, whyNotFromLook, type IntakeApi, type IntakeEvent, type Made, type PartOutcome } from "@/lib/intake/run";

const part = (file: string, over: Partial<PlanPart> = {}): PlanPart => ({
  file, name: file.replace(".png", ""), partNumber: `PN-${file}`, quantity: 2, materialRead: "AL 6061-T6", grade: "Aluminum, ANSI 6061", processGroup: "Machining",
  processReason: null, shape: { kind: "block", lengthMm: 120, widthMm: 60, heightMm: 12 }, holes: [], unsure: [], ...over,
});
const plan = (over: Partial<IntakePlan> = {}): IntakePlan =>
  ({ projectName: " Bracket job ", bomName: "From drawings", location: "India", annualVolume: 5000, batchSize: null, parts: [part("a.png")], cadFiles: [], ...over });
const file = (name: string) => new File(["x"], name);

/** A server that records what it was asked, in order. `fail` names a call to refuse. */
function server(fail?: (call: string) => string | null, analysis: boolean[] = [true]) {
  const calls: string[] = [];
  const say = <T>(call: string, answer: T): Promise<T> => {
    calls.push(call);
    const refusal = fail?.(call);
    return refusal ? Promise.reject(new Error(refusal)) : Promise.resolve(answer);
  };
  let item = 0, checks = 0;
  const api: IntakeApi = {
    createProject: name => say(`project ${name}`, { id: "P" }),
    createBom: (projectId, name) => say(`bom ${projectId} ${name}`, { id: "B" }),
    createItem: dto => say(`item ${dto.partNumber} qty ${dto.quantity} vol ${dto.annualVolume ?? "-"} grade ${dto.materialGrade ?? "-"}`, { id: `I${++item}` }),
    buildSolid: body => say(`solid ${body.name}${body.form ? ` as ${[body.form.corners, body.form.top].join("+")}` : ""}`, { fileName: `${body.name} (from drawing).step`, stepBase64: btoa("ISO-10303-21;"), volumeMm3: 1, surfaceAreaMm2: 1,
      boundingBox: { length: 1, width: 1, height: 1, diagonal: 1 }, holesPlaced: 0, holesLeftOut: body.name.includes("tight") ? 2 : 0,
      ...(body.form ? { form: { assumptions: ["Corners rounded at 14.4 mm (the picture shows rounded corners; the radius is assumed)."], notes: ["Rounded at 2.9 mm: 5.8 mm does not fit this body."] } } : {}) }),
    uploadFiles: (id, files) => say(`upload ${id} ${[files.file2d?.name, files.file3d?.name].filter(Boolean).join(" + ")}`, null),
    setProcessGroup: (id, group) => say(`group ${id} ${group}`, null),
    analyse: id => say(`analyse ${id}`, { status: { ready: analysis[Math.min(checks++, analysis.length - 1)] ?? true, missing: ["cad_features"] } }),
    applyScenario: (id, request) => say(`apply ${id} ${request.location} ${request.route.mode} ${request.materialGrade} vol ${request.annualVolume ?? "-"} batch ${request.batchSize ?? "-"}${request.productionLifeYears != null ? ` life ${request.productionLifeYears}` : ""}`, null),
    importCad: (bomId, f) => say(`import ${bomId} ${f.name}`, null),
  };
  return { api, calls };
}
const run = (p: IntakePlan, s: ReturnType<typeof server>, names = ["a.png", "b.png", "asm.zip"]) => {
  const events: IntakeEvent[] = [];
  return runIntake(p, new Map(names.map(n => [n, file(n)])), s.api, e => events.push(e), () => Promise.resolve()).then(result => ({ result, events }));
};

describe("runIntake", () => {
  it("creates the project and its BOM, then takes a drawing all the way to a cost, in the order the engines need", async () => {
    const s = server();
    const { result, events } = await run(plan(), s);
    expect(s.calls).toEqual([
      "project Bracket job", "bom P From drawings",
      "item PN-a.png qty 2 vol 5000 grade Aluminum, ANSI 6061",
      "solid PN-a.png", "upload I1 a.png + PN-a.png (from drawing).step",
      "group I1 Machining", "analyse I1", "apply I1 India auto Aluminum, ANSI 6061 vol 5000 batch -",
    ]);
    expect(result).toEqual({ projectId: "P", bomId: "B", cadImported: 0, parts: [{ file: "a.png", itemId: "I1", costed: true, detail: "" }] });
    expect(events.at(-1)).toEqual({ key: "part:a.png", title: "a", state: "done", detail: "Costed from a model built from the drawing (approximate)." });
  });

  it("asks for a picture's 3D look as soon as the picture is stored, goes on without waiting, and never fails a part for it", async () => {
    const s = server();
    let answer: () => Promise<unknown> = () => new Promise(() => undefined);          // a look that is never ready
    const looks: string[] = [];
    s.api.startLook = id => { looks.push(id); s.calls.push(`look ${id}`); return answer(); };
    const waited = await run(plan({ parts: [part("a.png"), part("b.jpg")] }), s, ["a.png", "b.jpg"]);
    expect(s.calls.slice(2, 7)).toEqual(["item PN-a.png qty 2 vol 5000 grade Aluminum, ANSI 6061", "solid PN-a.png", "upload I1 a.png + PN-a.png (from drawing).step", "look I1", "group I1 Machining"]);
    expect(looks).toEqual(["I1", "I2"]);
    expect(waited.result.parts.map(p => p.costed)).toEqual([true, true]);

    // refused (no generator set up, the day's looks used), or thrown outright: the part is costed all the same
    for (const refusal of [() => Promise.reject(new Error("The 3D look is not set up on this server.")), () => { throw new Error("no network"); }]) {
      const again = server();
      answer = refusal;
      again.api.startLook = () => answer();
      const { result, events } = await run(plan(), again);
      expect(result.parts).toEqual([{ file: "a.png", itemId: "I1", costed: true, detail: "" }]);
      expect(events.some(e => e.state === "failed")).toBe(false);
    }
  });

  it("asks for no look of a PDF drawing: it is not a picture of the part", async () => {
    const s = server();
    const looks: string[] = [];
    s.api.startLook = id => { looks.push(id); return Promise.resolve(null); };
    await run(plan({ parts: [part("drawing.pdf")] }), s, ["drawing.pdf"]);
    expect(looks).toEqual([]);
  });

  it("keeps the recipe the model was built from with the part's settings, so the chat beside the part can build it again", async () => {
    const s = server();
    const applied: Record<string, unknown>[] = [];
    const inner = s.api;
    s.api = { ...inner, applyScenario: (id, request) => { applied.push(request.scenarioPatch); return inner.applyScenario(id, request); } };
    const p = plan();
    await run(p, s);
    const made = p.parts.find(part => part.shape);
    expect(applied).toEqual([{ modelRecipe: { shape: made?.shape, holes: made?.holes, form: made?.form ?? null } }]);
  });

  it("builds a part that was seen to be put together from bodies and cuts from that sketch, and keeps the sketch in its recipe", async () => {
    const s = server();
    const sketch = { solids: [
      { op: "add" as const, kind: "box" as const, axis: "z" as const, lo: [0, 0, 0] as [number, number, number], hi: [100, 62, 8] as [number, number, number], corner: 5, what: "base plate" },
      { op: "add" as const, kind: "cylinder" as const, axis: "z" as const, lo: [33, 14, 8] as [number, number, number], hi: [67, 48, 34] as [number, number, number], corner: 0, what: "boss" },
    ] };
    const built: unknown[] = [], applied: Record<string, unknown>[] = [];
    const build = s.api.buildSolid.bind(s.api), apply = s.api.applyScenario.bind(s.api);
    s.api.buildSolid = async body => {
      built.push(body.sketch ?? null);
      const solid = await build(body);
      return body.sketch ? { ...solid, form: { assumptions: ["Put together from what the file shows: base plate, boss."], notes: [] } } : solid;
    };
    s.api.applyScenario = (id, request) => { applied.push(request.scenarioPatch); return apply(id, request); };
    const p = plan();
    const seen = p.parts.find(candidate => candidate.shape);
    if (!seen) throw new Error("the plan has no part with a shape");
    seen.sketch = sketch;
    const { result } = await run(p, s);
    expect(built).toContain(sketch);
    expect(applied).toContainEqual({ modelRecipe: { shape: seen.shape, holes: seen.holes, form: seen.form ?? null, sketch } });
    expect(result.parts.find(made => made.file === seen.file)?.detail).toContain("Built as the picture shows it, with these assumed: Put together from what the file shows: base plate, boss.");
  });

  it("says so when the part's size is a typical one chosen from the suggestions, as the cost stands on it", async () => {
    const s = server();
    const p = plan();
    const assumed = { ...p, parts: p.parts.map(part => (part.shape ? { ...part, sizeAssumed: true } : part)) };
    const { events } = await run(assumed, s);
    expect(events.at(-1)?.detail).toBe("Costed from a model built from the drawing (approximate). Its overall size is a typical one chosen from the suggestions, not a measured one.");
    // A size the drawing states or the person typed says nothing of the kind.
    expect((await run(plan(), server())).events.at(-1)?.detail).toBe("Costed from a model built from the drawing (approximate).");
  });

  it("creates a part it cannot cost with its drawing, and does not analyse or cost it", async () => {
    const s = server();
    const { result } = await run(plan({ parts: [part("a.png", { shape: null }), part("b.png", { grade: null })] }), s);
    expect(s.calls.slice(2)).toEqual([
      "item PN-a.png qty 2 vol 5000 grade Aluminum, ANSI 6061", "upload I1 a.png",
      "item PN-b.png qty 2 vol 5000 grade -", "solid PN-b.png", "upload I2 b.png + PN-b.png (from drawing).step",
    ]);
    expect(result.parts.map(p => [p.costed, p.detail])).toEqual([
      [false, "The drawing gives no overall size, so no model can be built: the part is created without a cost."], [false, "Choose the material grade to cost this part."]]);
  });

  it("goes on to the next part when one fails, and says where it stopped", async () => {
    const s = server(call => (call === "solid PN-a.png" ? "The CAD engine did not answer." : null));
    const { result, events } = await run(plan({ parts: [part("a.png"), part("b.png")] }), s);
    expect(result.parts).toEqual([
      { file: "a.png", itemId: "I1", costed: false, detail: "Stopped while building the 3D model: The CAD engine did not answer." },
      { file: "b.png", itemId: "I2", costed: true, detail: "" },
    ]);
    expect(events.filter(e => e.state === "failed")).toHaveLength(1);
  });

  it("stops at once when the project cannot be created: nothing else is attempted", async () => {
    const s = server(call => (call.startsWith("project") ? "You do not have permission." : null));
    await expect(run(plan(), s)).rejects.toThrow("You do not have permission.");
    expect(s.calls).toEqual(["project Bracket job"]);
  });

  it("asks for the analysis again while it is not ready, and gives up after three tries", async () => {
    const ready = server(undefined, [false, true]);
    expect((await run(plan(), ready)).result.parts[0]?.costed).toBe(true);
    expect(ready.calls.filter(c => c.startsWith("analyse"))).toHaveLength(2);
    const never = server(undefined, [false]);
    const { result } = await run(plan(), never);
    expect(never.calls.filter(c => c.startsWith("analyse"))).toHaveLength(3);
    expect(result.parts[0]).toMatchObject({ costed: false, detail: "Stopped while analysing the model: The analysis is not complete (cad_features)." });
    expect(never.calls.some(c => c.startsWith("apply"))).toBe(false);
  });

  it("waits out a server that says it is busy and asks again, and treats any other refusal as a failure at once", async () => {
    let busy = 2;
    const s = server();
    const real = { ...s.api };
    s.api.uploadFiles = (id, files) => (busy-- > 0 ? Promise.reject(Object.assign(new Error("Too many requests"), { status: 429 })) : real.uploadFiles(id, files));
    expect((await run(plan(), s)).result.parts[0]?.costed).toBe(true);
    expect(busy).toBe(-1);                                       // refused twice, taken the third time

    const refused = server();
    refused.api.uploadFiles = () => Promise.reject(Object.assign(new Error("File type not allowed"), { status: 400 }));
    expect((await run(plan(), refused)).result.parts[0]).toMatchObject({ costed: false, detail: "Stopped while attaching the files: File type not allowed" });
  });

  it("says when holes did not fit the model, and sends CAD files to the import after the parts", async () => {
    const s = server();
    const { result } = await run(plan({ batchSize: 500, parts: [part("a.png", { partNumber: "tight" })], cadFiles: ["asm.zip", "missing.step"] }), s);
    expect(result.parts[0]).toMatchObject({ costed: true, detail: "2 holes do not fit the model and are not in the cost." });
    expect(s.calls.at(-2)).toBe("apply I1 India auto Aluminum, ANSI 6061 vol 5000 batch 500");
    expect(s.calls.at(-1)).toBe("import B asm.zip");
    expect(result.cadImported).toBe(1);
  });
});

describe("a project whose name is taken", () => {
  const taken = (names: string[], s: ReturnType<typeof server>) => {
    const create = s.api.createProject.bind(s.api);
    s.api.createProject = name => (names.includes(name) ? Promise.reject(Object.assign(new Error("A project with this name already exists. Please choose a different name."), { status: 409 })) : create(name));
    return s;
  };

  it("is created under the next free name, and the step says so", async () => {
    const s = taken(["Bracket job", "Bracket job (2)"], server());
    const { result, events } = await run(plan(), s);
    expect(s.calls[0]).toBe("project Bracket job (3)");
    expect(events.find(e => e.key === "project" && e.state === "done")).toEqual({ key: "project", title: 'Project "Bracket job (3)"', state: "done", detail: 'Created under this name: "Bracket job" is taken.' });
    expect(result.parts[0]).toMatchObject({ costed: true });
  });

  it("stops, as before, when the project is refused for another reason", async () => {
    const s = server(call => (call.startsWith("project") ? "The server did not answer." : null));
    await expect(run(plan(), s)).rejects.toThrow("The server did not answer.");
    expect(s.calls).toEqual(["project Bracket job"]);
  });
});

describe("a stop while it runs", () => {
  const stoppingAt = (s: ReturnType<typeof server>, call: RegExp) => () => s.calls.some(c => call.test(c));

  it("ends the part in hand after its step, begins no other part or file, and says it was stopped", async () => {
    const s = server();
    const events: IntakeEvent[] = [];
    const result = await runIntake(plan({ parts: [part("a.png"), part("b.png")], cadFiles: ["asm.zip"] }), new Map(["a.png", "b.png", "asm.zip"].map(n => [n, file(n)])), s.api,
      e => events.push(e), () => Promise.resolve(), stoppingAt(s, /^upload I1/));
    expect(s.calls).toEqual(["project Bracket job", "bom P From drawings", "item PN-a.png qty 2 vol 5000 grade Aluminum, ANSI 6061", "solid PN-a.png", "upload I1 a.png + PN-a.png (from drawing).step"]);
    expect(result).toEqual({ projectId: "P", bomId: "B", cadImported: 0, stopped: true, parts: [{ file: "a.png", itemId: "I1", costed: false, detail: "Stopped before it was costed." }] });
    expect(events.at(-1)).toEqual({ key: "part:a.png", title: "a", state: "done", detail: "Created without a cost: stopped before it was costed." });
  });

  it("does not ask for the analysis again once stopped, and is not marked stopped when no stop was asked", async () => {
    const waiting = server(undefined, [false, false, true]);
    const result = await runIntake(plan(), new Map([["a.png", file("a.png")]]), waiting.api, () => undefined, () => Promise.resolve(), stoppingAt(waiting, /^analyse I1/));
    expect(waiting.calls.filter(c => c.startsWith("analyse"))).toHaveLength(1);
    expect(waiting.calls.some(c => c.startsWith("apply"))).toBe(false);
    expect(result.parts[0]).toMatchObject({ costed: false, detail: "Stopped before it was costed." });
    expect((await run(plan(), server())).result).not.toHaveProperty("stopped");
  });
});

describe("partPath", () => {
  const made = (parts: PartOutcome[]) => ({ projectId: "p1", bomId: "b1", parts, cadImported: 0 });
  const outcome = (itemId: string | null, costed: boolean): PartOutcome => ({ file: `${itemId ?? "none"}.png`, itemId, costed, detail: "" });

  it("is the Manufacturing Intelligence page of the first costed part, whatever came before it", () => {
    expect(partPath(made([outcome("i1", false), outcome("i2", true), outcome("i3", true)]))).toBe("/projects/p1/bom/b1/items/i2/manufacturing-intelligence");
  });

  it("is the first part that was created when none has a cost", () => {
    expect(partPath(made([outcome(null, false), outcome("i2", false)]))).toBe("/projects/p1/bom/b1/items/i2/manufacturing-intelligence");
  });

  it("is nothing when no part was made here, and the BOM is where to go", () => {
    expect(partPath(made([]))).toBeNull();
    expect(partPath(made([outcome(null, false)]))).toBeNull();
    expect(bomPath(made([]))).toBe("/projects/p1/bom/b1");
  });
});

describe("stepFile", () => {
  it("is the built STEP as an uploadable file under the name that says where it came from", async () => {
    const made = stepFile({ fileName: "TEST-100 (from drawing).step", stepBase64: btoa("ISO-10303-21;") });
    expect(made.name).toBe("TEST-100 (from drawing).step");
    expect(await made.text()).toBe("ISO-10303-21;");
  });

  it("sends the production life with the cost request when the plan has one, and leaves it to the engine when it has none", async () => {
    const stated = server();
    await run(plan({ productionLifeYears: 7 }), stated);
    expect(stated.calls.find(c => c.startsWith("apply "))).toMatch(/ vol 5000 batch - life 7$/);
    const none = server();
    await run(plan(), none);
    expect(none.calls.find(c => c.startsWith("apply "))).toMatch(/ vol 5000 batch -$/);
  });

  it("builds a body as its picture shows it, and says what was assumed for it; a part with no such look is built as before", async () => {
    const s = server();
    const cover = part("cover.png", { form: { corners: "rounded", top: "domed", topEdge: null, taper: null, open: null } });
    const { result, events } = await run(plan({ parts: [cover, part("tight.png", { form: { corners: "rounded", top: "flat", topEdge: null, taper: null, open: null } }), part("a.png")] }), s, ["cover.png", "tight.png", "a.png"]);
    expect(s.calls.filter(c => c.startsWith("solid "))).toEqual(["solid PN-cover.png as rounded+domed", "solid PN-tight.png as rounded+flat", "solid PN-a.png"]);
    expect(result.parts.map(p => p.detail)).toEqual([
      "Built as the picture shows it, with these assumed: Corners rounded at 14.4 mm (the picture shows rounded corners; the radius is assumed). Rounded at 2.9 mm: 5.8 mm does not fit this body.",
      "Built as the picture shows it, with these assumed: Corners rounded at 14.4 mm (the picture shows rounded corners; the radius is assumed). Rounded at 2.9 mm: 5.8 mm does not fit this body. 2 holes do not fit the model and are not in the cost.",
      "",
    ]);
    expect(events.filter(e => e.state === "done" && e.key.includes("cover")).at(-1)?.detail).toMatch(/^Costed from a model built from the drawing \(approximate\)\. Built as the picture shows it, with these assumed: Corners rounded at 14\.4 mm/);
  });
});


describe("a part given its own 3D model with its drawing", () => {
  const own = part("cover.pdf", { name: "Back Cover", model: "Back cover.STEP", shape: null, processGroup: "Plastic Molding", grade: "ABS, General Purpose" });

  it("is one part, costed from that model: nothing is built from the drawing, and the STEP is not imported as a second part", async () => {
    const s = server();
    const patches: Record<string, unknown>[] = [];
    const inner = s.api;
    s.api = { ...inner, applyScenario: (id, request) => { patches.push(request.scenarioPatch); return inner.applyScenario(id, request); } };
    const { result, events } = await run(plan({ parts: [own], cadFiles: [] }), s, ["cover.pdf", "Back cover.STEP"]);
    expect(s.calls.slice(2, 6)).toEqual(["item PN-cover.pdf qty 2 vol 5000 grade ABS, General Purpose", "upload I1 cover.pdf + Back cover.STEP", "group I1 Plastic Molding", "analyse I1"]);
    expect(s.calls.some(call => call.startsWith("solid") || call.startsWith("import"))).toBe(false);
    expect(s.calls.at(-1)).toMatch(/^apply I1 India auto ABS, General Purpose/);
    expect(patches).toEqual([{}]);                                                       // no recipe: the model is the person's own, not one to build again
    expect(result).toMatchObject({ cadImported: 0, parts: [{ file: "cover.pdf", itemId: "I1", costed: true, detail: "Costed from your 3D model (Back cover.STEP), with cover.pdf kept as its drawing." }] });
    expect(events.map(e => e.detail)).toContain("Analysing your 3D model for Plastic Molding");
    expect(fromPicture({ file: "cover.png", shows: "shaded_picture", model: "Back cover.STEP" })).toBe(false);   // it needs no model made of its picture
  });

  it("is costed from its model alone when it has no drawing: the STEP is its model, never sent as a 2D drawing", async () => {
    const s = server();
    const alone = part("Hinge bracket.step", { name: "Hinge bracket", model: "Hinge bracket.step", shape: null, processGroup: "Machining", grade: "Aluminum, ANSI 6061" });
    const { result } = await run(plan({ parts: [alone], cadFiles: [] }), s, ["Hinge bracket.step"]);
    expect(s.calls).toContain("upload I1 Hinge bracket.step");
    expect(s.calls.some(call => call.startsWith("solid") || call.startsWith("import"))).toBe(false);
    expect(result).toMatchObject({ cadImported: 0, parts: [{ file: "Hinge bracket.step", costed: true, detail: "Costed from your 3D model (Hinge bracket.step)." }] });
  });

  it("is still created, with its drawing and its model, when its process or its grade is not known: it only has no cost yet", async () => {
    const s = server();
    const { result } = await run(plan({ parts: [{ ...own, grade: null }], cadFiles: [] }), s, ["cover.pdf", "Back cover.STEP"]);
    expect(s.calls).toContain("upload I1 cover.pdf + Back cover.STEP");
    expect(s.calls.some(call => call.startsWith("apply") || call.startsWith("solid"))).toBe(false);
    expect(result.parts).toEqual([{ file: "cover.pdf", itemId: "I1", costed: false, detail: "Choose the material grade to cost this part." }]);
  });

  it("is built from what the drawing states when the model's file is not here any more (a chat kept from before has only its name)", async () => {
    const s = server();
    const stated = { ...own, shape: { kind: "block", lengthMm: 170, widthMm: 94, heightMm: 48 } as const };
    await runIntake(plan({ parts: [stated], cadFiles: [] }), new Map([["cover.pdf", file("cover.pdf")], ["Back cover.STEP", new File([], "Back cover.STEP")]]), s.api, () => undefined, () => Promise.resolve());
    expect(s.calls).toContain("solid PN-cover.pdf");
    expect(s.calls).toContain("upload I1 cover.pdf + PN-cover.pdf (from drawing).step");
  });
});

describe("a conversation that makes the parts first, for their 3D models", () => {
  const SOLID = { fileName: "PN-a.png (from 3D model).step", stepBase64: btoa("ISO-10303-21;"), volumeMm3: 117700, surfaceAreaMm2: 30000, sizeMm: [120, 83.74, 40] as [number, number, number], kept: 1,
    holes: [{ xMm: 0, yMm: 0, diameterMm: 16.8, fromMm: 0, toMm: 40 }, { xMm: 46.8, yMm: 27.2, diameterMm: 7.8, fromMm: 0, toMm: 10 }] };
  /** The server of the tests above, with a look for each part and the calls a part made early needs. */
  function early(lookSolid: IntakeApi["lookSolid"] = () => Promise.resolve(SOLID)) {
    const s = server();
    s.api.startLook = id => { s.calls.push(`look ${id}`); return Promise.resolve(null); };
    s.api.updateItem = (id, fields) => { s.calls.push(`update ${id} ${JSON.stringify(fields)}`); return Promise.resolve(null); };
    s.api.lookSolid = (id, body) => { s.calls.push(`look solid ${id} ${body.sizeMm.join("x")} ${body.name}`); return lookSolid(id, body); };
    return s;
  }
  const begin = (p: IntakePlan, s: ReturnType<typeof server>, names = ["a.png"]) => {
    const events: IntakeEvent[] = [];
    return beginIntake(p, new Map(names.map(n => [n, file(n)])), s.api, e => events.push(e), () => Promise.resolve()).then(made => ({ made, events }));
  };
  const carryOn = (p: IntakePlan, s: ReturnType<typeof server>, made: Made, names = ["a.png"]) => {
    const events: IntakeEvent[] = [];
    return runIntake(p, new Map(names.map(n => [n, file(n)])), s.api, e => events.push(e), () => Promise.resolve(), () => false, made).then(result => ({ result, events }));
  };

  it("creates the project, the BOM and a part for each picture with the picture stored, asks for its look, and costs nothing yet", async () => {
    const s = early();
    const { made, events } = await begin(plan({ annualVolume: null, parts: [part("a.png", { grade: null, processGroup: null }), part("drawing.pdf")] }), s, ["a.png", "drawing.pdf"]);
    expect(s.calls).toEqual(["project Bracket job", "bom P From drawings", "item PN-a.png qty 2 vol - grade -", "upload I1 a.png", "look I1"]);
    expect(made).toEqual({ projectId: "P", bomId: "B", items: { "a.png": "I1" }, approved: [] });
    expect(events.at(-1)).toEqual({ key: "part:a.png", title: "a", state: "running", detail: "Created. Its cost follows your answers." });
  });

  it("makes no part first for a line drawing saved as a picture: a 3D model is made from a picture of the part itself only", async () => {
    expect(fromPicture({ file: "a.png" })).toBe(true);                                  // not told: taken as a picture
    expect(fromPicture({ file: "a.jpeg", shows: "shaded_picture" })).toBe(true);
    expect(fromPicture({ file: "a.png", shows: "line_drawing" })).toBe(false);
    expect(fromPicture({ file: "a.pdf", shows: "shaded_picture" })).toBe(false);          // only a picture file can be sent
    const s = early();
    const parts = [part("photo.png", { shows: "shaded_picture" }), part("sheet.png", { shows: "line_drawing" })];
    const { made } = await begin(plan({ parts }), s, ["photo.png", "sheet.png"]);
    expect(made.items).toEqual({ "photo.png": "I1" });
    expect(s.calls.filter(call => call.startsWith("look"))).toEqual(["look I1"]);
    // costed after the questions like a PDF drawing, and no look is asked for beside its cost either
    s.calls.length = 0;
    await carryOn(plan({ parts: [part("sheet.png", { shows: "line_drawing" })] }), s, { ...made, items: {} }, ["sheet.png"]);
    expect(s.calls.some(call => call.startsWith("item PN-sheet.png"))).toBe(true);
    expect(s.calls.some(call => call.startsWith("look"))).toBe(false);
  });

  it("stops when the project cannot be created, and leaves out a part that cannot", async () => {
    await expect(begin(plan(), server(call => (call.startsWith("project") ? "The database is away" : null)))).rejects.toThrow("The database is away");
    const refused = early();
    const inner = refused.api;
    refused.api = { ...inner, createItem: dto => (dto.partNumber === "PN-a.png" ? Promise.reject(new Error("Part number taken")) : inner.createItem(dto)) };
    const { made, events } = await begin(plan({ parts: [part("a.png"), part("b.png")] }), refused, ["a.png", "b.png"]);
    expect(made.items).toEqual({ "b.png": "I1" });
    expect(events.find(e => e.key === "part:a.png" && e.state === "failed")?.detail).toBe("Part number taken");
  });

  it("carries on with what was made: nothing is created twice, what was learnt is written to the part, and the picture is not sent again", async () => {
    const s = early();
    const { made } = await begin(plan({ annualVolume: null, parts: [part("a.png", { grade: null })] }), s);
    s.calls.length = 0;
    const { result } = await carryOn(plan(), s, made);
    expect(s.calls).toEqual([
      'update I1 {"annualVolume":5000,"material":"AL 6061-T6","materialGrade":"Aluminum, ANSI 6061"}',
      "solid PN-a.png", "upload I1 PN-a.png (from drawing).step",
      "group I1 Machining", "analyse I1", "apply I1 India auto Aluminum, ANSI 6061 vol 5000 batch -",
    ]);
    expect(result).toEqual({ projectId: "P", bomId: "B", cadImported: 0, parts: [{ file: "a.png", itemId: "I1", costed: true, detail: "" }] });
  });

  it("costs a solid part from its approved 3D model, rebuilt as CAD at the stated size, and says so", async () => {
    const s = early();
    const { made } = await begin(plan(), s);
    s.calls.length = 0;
    const applied: Record<string, unknown>[] = [];
    const inner = s.api;
    s.api = { ...inner, applyScenario: (id, request) => { applied.push(request.scenarioPatch); return inner.applyScenario(id, request); } };
    const { result, events } = await carryOn(plan(), s, { ...made, approved: ["a.png"] });
    expect(s.calls.slice(1, 3)).toEqual(["look solid I1 120x60x12 PN-a.png", "upload I1 PN-a.png (from 3D model).step"]);
    expect(s.calls.some(call => call.startsWith("solid "))).toBe(false);                  // the recipe is not built as well
    const said = "Costed from your approved 3D model, rebuilt as CAD at 120 × 83.7 × 40 mm with 2 round holes. It is as exact as the model, not as a drawing.";
    expect(events.at(-1)).toEqual({ key: "part:a.png", title: "a", state: "done", detail: said });
    expect(result.parts).toEqual([{ file: "a.png", itemId: "I1", costed: true, detail: said }]);
    expect(applied).toEqual([{}]);                                                        // no recipe is kept: the model was not built from one
  });

  it("builds the shape read from the picture when the 3D model cannot be rebuilt, and says why", async () => {
    const s = early(() => Promise.reject(new Error("This part is not made of levels along one axis, so its 3D model cannot be rebuilt as a solid.")));
    const { made } = await begin(plan(), s);
    s.calls.length = 0;
    const { result, events } = await carryOn(plan(), s, { ...made, approved: ["a.png"] });
    expect(s.calls.slice(1, 4)).toEqual(["look solid I1 120x60x12 PN-a.png", "solid PN-a.png", "upload I1 PN-a.png (from drawing).step"]);
    expect(events.at(-1)?.detail).toBe("Costed from a model built from the drawing (approximate). Your 3D model could not be rebuilt as CAD (This part is not made of levels along one axis, so its 3D model cannot be rebuilt as a solid), so the shape read from the picture was built.");
    expect(result.parts.at(0)?.costed).toBe(true);
  });

  it("costs a thin-walled part from the shape read from the picture, with its stated wall, and says the model is only shown", async () => {
    const s = early();
    const shell = part("a.png", { shape: { kind: "shell", lengthMm: 180, widthMm: 120, heightMm: 40, wallMm: 2 }, processGroup: "Plastic Molding", grade: "ABS, High Impact" });
    const { made } = await begin(plan({ parts: [shell] }), s);
    s.calls.length = 0;
    const { events } = await carryOn(plan({ parts: [shell] }), s, { ...made, approved: ["a.png"] });
    expect(s.calls.some(call => call.startsWith("look solid"))).toBe(false);
    expect(s.calls).toContain("solid PN-a.png");
    expect(events.at(-1)?.detail).toBe("Costed from a model built from the drawing (approximate). Your 3D model is shown, and the cost is from the shape read from the picture: it is thin-walled, and a generated model cannot show a wall's thickness.");
  });

  it("costs a hollow body from the shape read from the picture although no wall was stated: a model made from outside is solid where the picture did not look", async () => {
    const s = early();
    const housing = part("a.png", { form: { corners: "rounded", top: "flat", topEdge: "sharp", taper: "none", open: "bottom" } });
    const { made } = await begin(plan({ parts: [housing] }), s);
    s.calls.length = 0;
    const { events } = await carryOn(plan({ parts: [housing] }), s, { ...made, approved: ["a.png"] });
    expect(s.calls.some(call => call.startsWith("look solid"))).toBe(false);
    expect(s.calls).toContain("solid PN-a.png as rounded+flat");
    expect(events.at(-1)?.detail).toContain("Your 3D model is shown, and the cost is from the shape read from the picture: it is hollow (open at the bottom), and a generated model cannot show how thick its wall is.");
  });

  it("does not use a 3D model the person did not approve", async () => {
    const s = early();
    const { made } = await begin(plan(), s);
    s.calls.length = 0;
    const { events } = await carryOn(plan(), s, made);
    expect(s.calls.some(call => call.startsWith("look solid"))).toBe(false);
    expect(events.at(-1)?.detail).toBe("Costed from a model built from the drawing (approximate).");
  });

  it("says which parts a generated model is sound for: a solid body, and no other", () => {
    expect(whyNotFromLook({ kind: "block", lengthMm: 120, widthMm: 80, heightMm: 40 })).toBeNull();
    expect(whyNotFromLook({ kind: "shell", lengthMm: 180, widthMm: 120, heightMm: 40, wallMm: 2 })).toMatch(/thin-walled/);
    expect(whyNotFromLook({ kind: "sheet", lengthMm: 200, widthMm: 100, thicknessMm: 2 })).toMatch(/sheet/);
    expect(whyNotFromLook({ kind: "turned", segments: [{ diameterMm: 30, lengthMm: 80 }], boreDiameterMm: null })).toMatch(/turned/);
    expect(whyNotFromLook(null)).toMatch(/size is not known/);
    const solid = { kind: "block", lengthMm: 120, widthMm: 80, heightMm: 40 } as const;
    expect(whyNotFromLook(solid, { open: "top" })).toMatch(/hollow \(open at the top\)/);
    expect(whyNotFromLook(solid, { open: null })).toBeNull();
    expect(whyNotFromLook(solid, null)).toBeNull();
  });
});

describe("a CAD file's parts", () => {
  /** The server above, with an import that answers its id and then the states `states` in turn (the last one repeats). */
  function importing(states: { status: string; createdItemIds?: string[]; errorDetail?: string | null }[], analysis: boolean[] = [true]) {
    const s = server(undefined, analysis);
    let asked = 0;
    s.api.importCad = (bomId, f) => { s.calls.push(`import ${bomId} ${f.name}`); return Promise.resolve({ id: "U1" }); };
    const upload = (id: string) => {
      const state = states[Math.min(asked++, states.length - 1)] ?? { status: "running" };
      s.calls.push(`upload state ${id} ${state.status}`);
      return Promise.resolve({ status: state.status, createdItemIds: state.createdItemIds ?? [], errorDetail: state.errorDetail ?? null });
    };
    s.api.cadUpload = upload;
    return { ...s, upload };
  }
  const lastOf = (events: IntakeEvent[], key: string) => events.filter(e => e.key === key).at(-1);

  it("waits for the import, analyses each part it made from its own 3D model, and hands the parts to the chat uncosted, asking for the material", async () => {
    const s = importing([{ status: "queued" }, { status: "running" }, { status: "done", createdItemIds: ["C1"] }]);
    const { result, events } = await run(plan({ parts: [], cadFiles: ["Back cover.STEP"] }), s, ["Back cover.STEP"]);
    expect(s.calls).toEqual(["project Bracket job", "bom P From drawings", "import B Back cover.STEP", "upload state U1 queued", "upload state U1 running", "upload state U1 done", "analyse C1"]);
    // The part opens beside the chat (its id is in the result), with no cost made on a material nobody named.
    expect(result.parts).toHaveLength(1);
    expect(result.parts[0]).toMatchObject({ file: "Back cover.STEP", itemId: "C1", costed: false });
    expect(result.parts[0]?.detail).toMatch(/^Analysed from its own 3D model\. Name its material in the chat/);
    expect(s.calls.some(call => call.startsWith("apply"))).toBe(false);
    expect(lastOf(events, "cad:Back cover.STEP")).toMatchObject({ state: "done", detail: "Imported: 1 part. Name its material in the chat to cost it." });
  });

  it("shows the first ten parts of a large assembly beside the chat and says the rest are in the BOM", async () => {
    const ids = Array.from({ length: 14 }, (_, n) => `C${n + 1}`);
    const s = importing([{ status: "done", createdItemIds: ids }]);
    const { result, events } = await run(plan({ parts: [], cadFiles: ["asm.zip"] }), s, ["asm.zip"]);
    expect(result.parts.map(p => p.itemId)).toEqual(ids.slice(0, 10));
    expect(s.calls.filter(call => call.startsWith("analyse"))).toHaveLength(10);
    expect(lastOf(events, "cad:asm.zip")?.detail).toBe("Imported: 14 parts (the first 10 shown here, all 14 in the BOM). Name their material in the chat to cost them.");
  });

  it("says why an import failed, and says so plainly when the file held no part", async () => {
    const failed = await run(plan({ parts: [], cadFiles: ["asm.zip"] }), importing([{ status: "failed", errorDetail: "the STEP file has no solid in it" }]), ["asm.zip"]);
    expect(failed.result.parts).toEqual([]);
    expect(lastOf(failed.events, "cad:asm.zip")).toMatchObject({ state: "failed", detail: "The import failed: the STEP file has no solid in it" });
    const empty = await run(plan({ parts: [], cadFiles: ["asm.zip"] }), importing([{ status: "done", createdItemIds: [] }]), ["asm.zip"]);
    expect(lastOf(empty.events, "cad:asm.zip")?.detail).toBe("Imported: no part was found in the file.");
  });

  it("keeps a part whose analysis is still running, and leaves an import that does not finish in time to the BOM", async () => {
    const slow = await run(plan({ parts: [], cadFiles: ["asm.zip"] }), importing([{ status: "done", createdItemIds: ["C1"] }], [false]), ["asm.zip"]);
    expect(slow.result.parts).toHaveLength(1);
    expect(slow.result.parts[0]).toMatchObject({ file: "asm.zip", itemId: "C1", costed: false });
    expect(slow.result.parts[0]?.detail).toMatch(/^Imported\. Its analysis is still running/);
    const never = importing([{ status: "running" }]);
    const late = await run(plan({ parts: [], cadFiles: ["asm.zip"] }), never, ["asm.zip"]);
    expect(late.result.parts).toEqual([]);
    expect(lastOf(late.events, "cad:asm.zip")).toMatchObject({ state: "done", detail: "Import started: its parts appear in the BOM as it finishes." });
    expect(never.calls.filter(call => call.startsWith("upload state")).length).toBeGreaterThan(50);   // asked through the whole wait, then let go
  });

  it("stops asking after the import, and analyses nothing more, once the person stops", async () => {
    let stop = false;
    const s = importing([{ status: "running" }, { status: "done", createdItemIds: ["C1", "C2"] }]);
    s.api.cadUpload = id => { stop = true; return s.upload(id); };
    const result = await runIntake(plan({ parts: [], cadFiles: ["asm.zip"] }), new Map([["asm.zip", file("asm.zip")]]), s.api, () => undefined, () => Promise.resolve(), () => stop);
    expect(s.calls.filter(call => call.startsWith("upload state"))).toHaveLength(1);
    expect(s.calls.some(call => call.startsWith("analyse"))).toBe(false);
    expect(result.parts).toEqual([]);
  });
});

describe("a zip planned before anything was created, on Create", () => {
  const assemblyPlan = {
    name: "Cylinder liner", location: "India", annualVolume: 5000, productionLifeYears: 5, fallback: { processGroup: "Machining", materialGrade: "Aluminum, ANSI 6061" },
    parts: [{ key: "0:2", processGroup: "Die Casting", materialGrade: "Generic Aluminum, AA 380", why: "A thick sleeve is cast." }],
    understood: "", decisions: [], costing: "", open: [], sources: [],
  };
  const planned = () => plan({ parts: [], cadFiles: ["liner.zip"], location: "India", annualVolume: 5000, productionLifeYears: 5, assembly: { file: "liner.zip", uploadId: "U1", plan: assemblyPlan } });
  /** The server above, where the held upload is put in the BOM and is done after one more asking, its items told with their parts. */
  function approving(failOn?: string) {
    const s = server(failOn ? call => (call === failOn ? "the analysis failed" : null) : undefined);
    let asked = 0;
    s.api.approveCad = (uploadId, bomId) => { s.calls.push(`approve ${uploadId} ${bomId}`); return Promise.resolve(null); };
    s.api.cadUpload = id => {
      s.calls.push(`upload state ${id}`);
      return Promise.resolve(++asked < 2 ? { status: "materializing", createdItemIds: [], errorDetail: null }
        : { status: "done", createdItemIds: ["A1", "S1", "F1"], errorDetail: null, result: { items: [{ id: "A1", definition: null }, { id: "S1", definition: "0:2" }, { id: "F1", definition: "0:3" }] } });
    };
    return s;
  }

  it("puts the read file in the BOM instead of importing it again, and costs every part as the plan says, the assembly by its parts", async () => {
    const s = approving();
    const { result, events } = await run(planned(), s, ["liner.zip"]);
    expect(s.calls.filter(call => call.startsWith("import"))).toEqual([]);
    expect(s.calls).toEqual([
      "project Bracket job", "bom P From drawings", "approve U1 B", "upload state U1", "upload state U1",
      "group S1 Die Casting", "analyse S1", "apply S1 India auto Generic Aluminum, AA 380 vol 5000 batch - life 5",
      "group F1 Machining", "analyse F1", "apply F1 India auto Aluminum, ANSI 6061 vol 5000 batch - life 5",
    ]);
    expect(result.cadImported).toBe(1);
    expect(result.parts).toEqual([
      { file: "liner.zip", itemId: "S1", costed: true, detail: "Costed from its own 3D model as Die Casting, Generic Aluminum, AA 380." },
      { file: "liner.zip", itemId: "F1", costed: true, detail: "Costed from its own 3D model as Machining, Aluminum, ANSI 6061." },
    ]);
    expect(events.filter(e => e.key === "cad:liner.zip").at(-1)).toMatchObject({ state: "done", detail: "3 items in the BOM; 2 of 2 parts costed." });
  });

  it("says why a part put in the BOM without a model of its own (too large to keep) is not costed, and costs the others", async () => {
    const s = approving();
    const ask = s.api.cadUpload?.bind(s.api);
    s.api.cadUpload = async id => {
      const upload = await (ask ?? (() => Promise.reject(new Error("no upload"))))(id);
      return upload.status !== "done" ? upload : { ...upload, result: { ...upload.result, withoutModel: [{ definition: "0:2", reason: "Its own 3D model is too large to keep (over 50 MB), so Front cover was created without one." }] } };
    };
    const { result, events } = await run(planned(), s, ["liner.zip"]);
    expect(s.calls.some(call => call.endsWith(" S1") || call.includes(" S1 "))).toBe(false);
    expect(result.parts).toEqual([
      { file: "liner.zip", itemId: "S1", costed: false, detail: "Not costed: Its own 3D model is too large to keep (over 50 MB), so Front cover was created without one." },
      { file: "liner.zip", itemId: "F1", costed: true, detail: "Costed from its own 3D model as Machining, Aluminum, ANSI 6061." },
    ]);
    expect(events.filter(e => e.key === "cad:liner.zip").at(-1)).toMatchObject({ state: "failed", detail: "3 items in the BOM; 1 of 2 parts costed." });
  });

  it("says which part could not be costed and costs the others", async () => {
    const s = approving("analyse S1");
    const { result, events } = await run(planned(), s, ["liner.zip"]);
    expect(result.parts.map(p => [p.itemId, p.costed])).toEqual([["S1", false], ["F1", true]]);
    expect(result.parts[0]?.detail).toBe("Not costed: the analysis failed");
    expect(events.filter(e => e.key === "cad:liner.zip").at(-1)).toMatchObject({ state: "failed", detail: "3 items in the BOM; 1 of 2 parts costed." });
  });

  /** What a build made before it asked anything: the project, its BOM, and the file imported into it. */
  const importedFirst = { projectId: "P9", bomId: "B9", items: {}, approved: [], cad: { file: "liner.zip", uploadId: "U1" } };
  const carryOn = (p: IntakePlan, s: ReturnType<typeof server>) => {
    const events: IntakeEvent[] = [];
    return runIntake(p, new Map([["liner.zip", file("liner.zip")]]), s.api, e => events.push(e), () => Promise.resolve(), () => false, importedFirst).then(result => ({ result, events }));
  };

  it("costs the parts of a file that was imported before the questions, without creating, importing or approving anything again", async () => {
    const s = approving();
    const { result, events } = await carryOn(planned(), s);
    expect(s.calls).toEqual([
      "upload state U1", "upload state U1",
      "group S1 Die Casting", "analyse S1", "apply S1 India auto Generic Aluminum, AA 380 vol 5000 batch - life 5",
      "group F1 Machining", "analyse F1", "apply F1 India auto Aluminum, ANSI 6061 vol 5000 batch - life 5",
    ]);
    expect(result).toMatchObject({ projectId: "P9", bomId: "B9", cadImported: 1 });
    expect(result.parts.map(p => [p.itemId, p.costed])).toEqual([["S1", true], ["F1", true]]);
    expect(events.some(e => e.detail === "Putting its parts in the BOM" || e.detail === "Sending to the CAD import")).toBe(false);
    expect(events.at(-1)).toMatchObject({ key: "cad:liner.zip", state: "done", detail: "3 items in the BOM; 2 of 2 parts costed." });
  });

  it("has the BOM's shown costs computed again when the parts are costed, so they are not left at 0.00, and never for a job that costed nothing", async () => {
    const s = approving();
    s.api.recalculateBom = bomId => { s.calls.push(`recalculate ${bomId}`); return Promise.resolve(null); };
    await carryOn(planned(), s);
    // once, after the last part: a file of two parts is too small for a look in between
    expect(s.calls.filter(call => call.startsWith("recalculate"))).toEqual(["recalculate B9"]);
    expect(s.calls.at(-1)).toBe("recalculate B9");

    const none = approving("analyse S1");
    none.api.recalculateBom = bomId => { none.calls.push(`recalculate ${bomId}`); return Promise.resolve(null); };
    none.api.analyse = () => Promise.reject(new Error("the engine is away"));
    const { result } = await carryOn(planned(), none);
    expect(result.parts.some(p => p.costed)).toBe(false);
    expect(none.calls.filter(call => call.startsWith("recalculate"))).toEqual([]);
  });

  it("shows the costs of a larger file as they come, a few parts at a time, and goes on when that asking fails", async () => {
    const s = server();
    const ids = Array.from({ length: 7 }, (_, n) => `I${n + 1}`);
    s.api.cadUpload = () => Promise.resolve({ status: "done", createdItemIds: ids, errorDetail: null, result: { items: ids.map((id, n) => ({ id, definition: `0:${n + 2}` })) } });
    let asked = 0;
    s.api.recalculateBom = bomId => { s.calls.push(`recalculate ${bomId}`); return ++asked === 1 ? Promise.reject(new Error("busy")) : Promise.resolve(null); };
    const { result } = await carryOn(planned(), s);
    expect(result.parts.filter(p => p.costed)).toHaveLength(7);
    const order = s.calls.filter(call => call.startsWith("apply") || call.startsWith("recalculate")).map(call => call.split(" ").slice(0, 2).join(" "));
    expect(order).toEqual(["apply I1", "apply I2", "apply I3", "recalculate B9", "apply I4", "apply I5", "apply I6", "recalculate B9", "apply I7", "recalculate B9"]);
  });

  it("writes the yearly quantity to the project as well, made just now or before the questions, and goes on when that fails", async () => {
    const s = approving();
    s.api.setProjectVolume = (projectId, annualVolume) => { s.calls.push(`project volume ${projectId} ${annualVolume}`); return Promise.reject(new Error("refused")); };
    const first = await carryOn(planned(), s);                      // the project was made before the questions
    expect(s.calls).toContain("project volume P9 5000");
    expect(first.result.parts.filter(p => p.costed)).toHaveLength(2);
    const fresh = approving();
    fresh.api.setProjectVolume = (projectId, annualVolume) => { fresh.calls.push(`project volume ${projectId} ${annualVolume}`); return Promise.resolve(null); };
    await run(planned(), fresh, ["liner.zip"]);                     // the project is made now
    expect(fresh.calls.filter(call => call.startsWith("project volume"))).toEqual(["project volume P 5000"]);
    // no yearly quantity stated: nothing is written
    const none = approving();
    none.api.setProjectVolume = () => { none.calls.push("project volume"); return Promise.resolve(null); };
    await run(plan({ parts: [], cadFiles: ["liner.zip"], annualVolume: null }), none, ["liner.zip"]);
    expect(none.calls).not.toContain("project volume");
  });

  it("does not import a file twice when it was imported first and no plan came of it: its parts are analysed and wait for their material", async () => {
    const s = approving();
    s.api.importCad = () => { s.calls.push("import again"); return Promise.resolve({ id: "U2" }); };
    const { result } = await carryOn(plan({ parts: [], cadFiles: ["liner.zip"] }), s);
    expect(s.calls).not.toContain("import again");
    expect(s.calls.filter(call => call.startsWith("apply"))).toEqual([]);
    expect(result.cadImported).toBe(1);
    expect(result.parts.every(p => !p.costed && p.detail.includes("Name its material"))).toBe(true);
  });
});
