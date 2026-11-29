import { describe, expect, it } from "vitest";

import type { IntakePlan, PlanPart } from "@/lib/intake/plan";
import { bomPath, partPath, runIntake, stepFile, type IntakeApi, type IntakeEvent, type PartOutcome } from "@/lib/intake/run";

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
    const apply = s.api.applyScenario;
    s.api.applyScenario = (id, request) => { applied.push(request.scenarioPatch); return apply(id, request); };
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
