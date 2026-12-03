import { describe, expect, it } from "vitest";

import type { DrawingReading } from "@/lib/api/drawing-readings";
import {
  carriesFiles, costable, modelOnly, modelOnlyParts, fileFacts, gradeFor, INTAKE_ACCEPT, intakeFileKind, isPicture, modelled, namedAfter, namelessFile, pairWithModels, planBlockers, planPart, processGroupFor, refusedFiles, shapeSummary, type IntakePlan,
  NO_CAD_FILE, type PlanPart,
} from "@/lib/intake/plan";

const GROUPS = ["Die Casting", "Forging", "Machining", "Plastic Molding", "Sand Casting", "Sheet Metal"];
const bracket: DrawingReading = {
  isDrawing: true, partName: "MOUNTING BRACKET", partNumber: "TEST-BRKT-100", revision: "B", material: "AL 6061-T6", units: "mm", quantity: 2,
  process: { family: "machining", reason: "Note 3 states 'MACHINE FROM PLATE'." },
  shape: { kind: "block", lengthMm: 120, widthMm: 60, heightMm: 12 },
  holes: [{ diameterMm: 6.6, depthMm: null, count: 4, thread: null }, { diameterMm: 6, depthMm: 10, count: 2, thread: "M6x1 - 6H" }],
  tightestToleranceMm: 0.1, surfaceFinishRaUm: 3.2, notes: [], unsure: ["The drill depth of the tapped holes is not stated."],
};

describe("intakeFileKind", () => {
  it("sends drawings to the reader and CAD files to the import, and takes nothing else", () => {
    expect(["bracket.PNG", "scan.jpeg", "shaft.pdf", "photo.webp"].map(intakeFileKind)).toEqual(["drawing", "drawing", "drawing", "drawing"]);
    expect(["part.step", "PART.STP", "assembly.zip", "Front Top Cover.x_t", "BRACKET.X_B"].map(intakeFileKind)).toEqual(["cad", "cad", "cad", "cad", "cad"]);
    expect(["notes.docx", "model.sldprt", "noextension"].map(intakeFileKind)).toEqual([null, null, null]);
  });
});

describe("the files the picker offers and the box does not take", () => {
  const offered = INTAKE_ACCEPT.split(",");

  it("offers what the box reads, and the CAD files and archives it does not read, so none is greyed out without a word", () => {
    for (const read of [".png", ".jpg", ".jpeg", ".webp", ".gif", ".pdf", ".step", ".stp", ".zip", ".x_t", ".x_b"]) expect(offered).toContain(read);
    // a folder of parts exported from a CAD system: every one of them can be chosen, and each is then answered
    for (const unread of [".sldprt", ".sldasm", ".catpart", ".prt", ".ipt", ".3dm", ".rar", ".7z"]) expect(offered).toContain(unread);
    expect(new Set(offered).size).toBe(offered.length);
    // offered is not taken: what is not read stays out of the files that are sent
    expect(offered.filter(extension => intakeFileKind(`part${extension}`) !== null).sort()).toEqual([".gif", ".jpeg", ".jpg", ".pdf", ".png", ".step", ".stp", ".webp", ".x_b", ".x_t", ".zip"]);
  });

  it("says of several native CAD files of one format what they are and what to add instead, in one line", () => {
    const catia = ["Front Bottom cover.CATPart", "Front Top Cover.CATPart", "Light Guide.CATPart"];
    expect(refusedFiles(catia)).toEqual([
      "3 files are CATIA (.catpart), not STEP, and are not read: Front Bottom cover.CATPart, Front Top Cover.CATPart, Light Guide.CATPart. "
      + "Export them from your CAD system as STEP (AP242) and add those.",
    ]);
    // a Parasolid file is read (the CAD engine converts it), so a folder of them is taken and nothing is said of it here
    expect(refusedFiles(["Front Bottom cover.x_t", "Front Top Cover.x_t", "Top.x_b"].filter(name => intakeFileKind(name) === null))).toEqual([]);
  });

  it("names one native CAD file by the system it is from, each format in its own line", () => {
    expect(refusedFiles(["Housing.SLDPRT", "Arm.ipt", "Cover.3DM"])).toEqual([
      "Housing.SLDPRT is a SolidWorks file (.sldprt), not STEP, and is not read. Export it from your CAD system as STEP (AP242) and add that.",
      "Arm.ipt is an Inventor file (.ipt), not STEP, and is not read. Export it from your CAD system as STEP (AP242) and add that.",
      "Cover.3DM is a Rhino file (.3dm), not STEP, and is not read. Export it from your CAD system as STEP (AP242) and add that.",
    ]);
    expect(refusedFiles(["Body.prt"])[0]).toMatch(/^Body\.prt is an NX or Creo file \(\.prt\)/);
  });

  it("sends an archive that is not a zip to one, and says what the box takes for anything else", () => {
    expect(refusedFiles(["parts.rar", "notes.docx", "noextension", "Top.dwg"])).toEqual([
      "Top.dwg is an AutoCAD file (.dwg), not STEP, and is not read. Export it from your CAD system as STEP (AP242) and add that.",
      "parts.rar is a .rar archive, which is not read. Unpack it and add a .zip of the STEP files.",
      "Not taken: notes.docx, noextension. The box takes PNG, JPEG, WebP, GIF and PDF drawings, STEP and Parasolid files and zips.",
    ]);
    expect(refusedFiles([])).toEqual([]);
  });
});

describe("a drawing and the STEP of the same part", () => {
  const drawn = (file: string, over: Partial<PlanPart> = {}): PlanPart =>
    ({ file, name: "Back Cover", partNumber: "BC-01", quantity: 1, materialRead: "ABS", grade: null, processGroup: null, processReason: null, shape: null, holes: [], unsure: [], ...over });
  const any = () => true;

  it("are one part: the STEP named as the part is its 3D model, and is no longer a file to import", () => {
    const paired = pairWithModels([drawn("Mave - Device Part Drawing.pdf")], ["Back cover.STEP"], any);
    expect(paired.parts).toEqual([drawn("Mave - Device Part Drawing.pdf", { model: "Back cover.STEP" })]);
    expect(paired.cadFiles).toEqual([]);
  });

  it("gives each model to the part it is named after: by the part's name, its number or its drawing's file, whatever the case and the dashes", () => {
    const parts = [drawn("p1.pdf", { name: "Front Top Cover", partNumber: "FTC-7" }), drawn("p2.pdf", { name: "Light guide", partNumber: "LG-200" }), drawn("strap button lh.png", { name: "Strap", partNumber: "S-1" })];
    const paired = pairWithModels(parts, ["LG-200.stp", "Front-Top-Cover_rev2.step", "Strap Button LH.step", "pack.zip", "Bracket.step"], any);
    expect(paired.parts.map(part => part.model)).toEqual(["Front-Top-Cover_rev2.step", "LG-200.stp", "Strap Button LH.step"]);
    expect(paired.cadFiles).toEqual(["pack.zip", "Bracket.step"]);                       // a zip, and a model no drawing is of, are imported as they are
  });

  it("takes one drawing and one model that are left over as the 2D and the 3D of one part, whatever they are called", () => {
    expect(pairWithModels([drawn("scan.pdf", { name: "Housing", partNumber: "H-9" })], ["export_final.step"], any).parts[0]?.model).toBe("export_final.step");
    // two drawings and one model named after neither: whose it is cannot be told, so it is given to none
    const unsure = pairWithModels([drawn("a.pdf", { name: "Housing", partNumber: "H-9" }), drawn("b.pdf", { name: "Lid", partNumber: "L-2" })], ["export_final.step"], any);
    expect(unsure.parts.every(part => part.model === undefined)).toBe(true);
    expect(unsure.cadFiles).toEqual(["export_final.step"]);
    // a name within a name counts only when it is long enough to be a name
    expect(pairWithModels([drawn("a.pdf", { name: "Lid", partNumber: "L-2" }), drawn("b.pdf", { name: "Cap", partNumber: "C-3" })], ["solid.step", "x.step"], any).cadFiles).toEqual(["solid.step", "x.step"]);
  });

  it("makes a STEP of one part that no drawing is of a part of its own, costed from its model; a zip or an assembly stays an import", () => {
    const alone = modelOnlyParts(["Bracket.step", "pack.zip", "frame.stp"], name => name !== "frame.stp");
    expect(alone.parts).toEqual([{ file: "Bracket.step", model: "Bracket.step", name: "Bracket", partNumber: "Bracket", quantity: 1, materialRead: null, grade: null, processGroup: null, processReason: null, shape: null, holes: [], unsure: [] }]);
    expect(alone.cadFiles).toEqual(["pack.zip", "frame.stp"]);
    expect(modelled(alone.parts[0] ?? drawn("x"))).toBe(true);
    expect(modelOnly(alone.parts[0] ?? drawn("x"))).toBe(true);
    expect(modelOnly(drawn("a.pdf", { model: "a.step" }))).toBe(false);
  });

  it("never gives a zip or an assembly to a drawing: they hold several parts and are imported as they are", () => {
    const part = drawn("Back cover.pdf");
    expect(pairWithModels([part], ["Back cover.zip"], any)).toEqual({ parts: [part], cadFiles: ["Back cover.zip"] });
    expect(pairWithModels([part], ["Back cover.step"], () => false)).toEqual({ parts: [part], cadFiles: ["Back cover.step"] });
    expect(pairWithModels([], ["Back cover.step"], any)).toEqual({ parts: [], cadFiles: ["Back cover.step"] });
    expect(pairWithModels([part], [], any)).toEqual({ parts: [part], cadFiles: [] });
  });

  it("is costed from its model: a part with its own model needs no stated size, only its process and its grade", () => {
    const own = drawn("Back cover.pdf", { model: "Back cover.STEP" });
    expect(modelled(own)).toBe(true);
    expect(modelled(drawn("Back cover.pdf"))).toBe(false);
    expect(costable(own)).toEqual({ ok: false, why: "Choose the process to cost this part." });
    expect(costable({ ...own, processGroup: "Plastic Molding", grade: "ABS, General Purpose" })).toEqual({ ok: true });
    expect(costable(drawn("Back cover.pdf", { processGroup: "Plastic Molding", grade: "ABS, General Purpose" }))).toMatchObject({ ok: false });   // no model at all
    const plan: IntakePlan = { projectName: "Back cover", bomName: "Parts", location: "", annualVolume: null, batchSize: null, parts: [{ ...own, processGroup: "Plastic Molding", grade: "ABS, General Purpose" }], cadFiles: [] };
    expect(planBlockers(plan)).toEqual(["Choose where the parts are made."]);
  });
});

describe("fileFacts", () => {
  it("says what a file shown by its name is, and how large", () => {
    expect(fileFacts("liner.zip", 4_404_019)).toBe("CAD pack · ZIP · 4.2 MB");
    expect(fileFacts("Back cover.STEP", 256_191)).toBe("STEP model · STEP · 250 KB");
    expect(fileFacts("shaft.stp", 52 * 1024 * 1024)).toBe("STEP model · STP · 52 MB");
    expect(fileFacts("drawing.pdf", 900)).toBe("PDF drawing · PDF · 900 B");
  });

  it("leaves out what it does not know: a size of nothing, a kind it has no word for, a name with no ending", () => {
    expect(fileFacts("liner.zip", 0)).toBe("CAD pack · ZIP");
    expect(fileFacts("notes.txt", 2048)).toBe("TXT · 2 KB");
    expect(fileFacts("noextension", Number.NaN)).toBe("");
  });
});

describe("isPicture", () => {
  it("is true for a picture the page can show, and not for a PDF drawing or a CAD file", () => {
    expect(["bracket.PNG", "scan.jpeg", "photo.jpg", "part.webp", "Pasted image 1.png", "anim.gif"].map(isPicture)).toEqual([true, true, true, true, true, true]);
    expect(["shaft.pdf", "part.step", "assembly.zip", "noextension"].map(isPicture)).toEqual([false, false, false, false]);
  });
});

describe("shapeSummary", () => {
  it("says what the model will be built as", () => {
    expect(shapeSummary(bracket.shape, bracket.holes)).toBe("Block 120 × 60 × 12 mm, 6 holes");
    expect(shapeSummary({ kind: "sheet", lengthMm: 300, widthMm: 200.5, thicknessMm: 2 }, [{ diameterMm: 5, depthMm: null, count: 1, thread: null }])).toBe("Sheet 300 × 200.5 mm, 2 mm thick, 1 hole");
    expect(shapeSummary({ kind: "turned", segments: [{ diameterMm: 80, lengthMm: 15 }, { diameterMm: 40, lengthMm: 60 }], boreDiameterMm: 20 }, [])).toBe("Turned, ⌀80 × 75 mm in 2 steps, ⌀20 bore");
    expect(shapeSummary(null, [])).toBe("No overall size on the drawing");
  });
});

describe("processGroupFor", () => {
  it("names the catalog's group for a family that has exactly one, and leaves casting to the person", () => {
    expect(processGroupFor("machining", GROUPS)).toBe("Machining");
    expect(processGroupFor("sheet_metal", GROUPS)).toBe("Sheet Metal");
    expect(processGroupFor("plastic_molding", GROUPS)).toBe("Plastic Molding");
    expect(processGroupFor("casting", GROUPS)).toBeNull();
    expect(processGroupFor("other", GROUPS)).toBeNull();
    expect(processGroupFor(undefined, GROUPS)).toBeNull();
    expect(processGroupFor("forging", ["Machining"])).toBeNull();          // not in this catalog
  });
});

describe("gradeFor", () => {
  const grades = ["Generic Aluminum, ANSI 6061 (LD30)", "Aluminum, ANSI 6061", "Aluminum, ANSI 7050", "Generic Stainless Steel, 416", "Steel, AISI 4140"];
  it("finds the grade that carries the drawing's designation number, the plainest name first", () => {
    expect(gradeFor("AL 6061-T6", grades)).toBe("Aluminum, ANSI 6061");
    expect(gradeFor("SS 416", grades)).toBe("Generic Stainless Steel, 416");
    expect(gradeFor("4140 steel, hardened", grades)).toBe("Steel, AISI 4140");
  });

  it("does not guess: no designation number, or none in the database, is no grade", () => {
    expect(gradeFor("Aluminium", grades)).toBeNull();
    expect(gradeFor("AL 2024-T3", grades)).toBeNull();
    expect(gradeFor("6061", ["Steel 16061"])).toBeNull();                   // a number inside another number is not it
    expect(gradeFor(null, grades)).toBeNull();
  });
});

describe("planPart", () => {
  it("turns a reading into a part to create, with the process the drawing indicates and no grade until one is matched", () => {
    expect(planPart("bracket.png", bracket, GROUPS)).toEqual({
      file: "bracket.png", name: "MOUNTING BRACKET", partNumber: "TEST-BRKT-100", quantity: 2, materialRead: "AL 6061-T6", grade: null,
      processGroup: "Machining", processReason: "Note 3 states 'MACHINE FROM PLATE'.", shape: bracket.shape, holes: bracket.holes,
      unsure: ["The drill depth of the tapped holes is not stated."],
    });
  });

  it("names a part after its file when the drawing has no title block, and takes nothing from a file that is not a drawing", () => {
    expect(planPart("flange rev2.pdf", { ...bracket, partName: null, partNumber: null, quantity: null, process: null }, GROUPS))
      .toMatchObject({ name: "flange rev2", partNumber: "flange rev2", quantity: 1, processGroup: null, processReason: null });
    expect(planPart("cat.jpg", { ...bracket, isDrawing: false }, GROUPS)).toBeNull();
  });

  it("carries the tolerances the drawing states and its general tolerance, and neither when the drawing states none", () => {
    const tolerance = { kind: "size" as const, stated: "2X Ø8 ±0.01", characteristic: null, nominalMm: 8, diameter: true, bandMm: 0.02, fit: null, count: 2, unsure: false };
    expect(planPart("bracket.png", { ...bracket, tolerances: [tolerance], generalTolerance: "ISO 2768-mK" }, GROUPS)).toMatchObject({ tolerances: [tolerance], generalTolerance: "ISO 2768-mK" });
    const none = planPart("bracket.png", { ...bracket, tolerances: [], generalTolerance: null }, GROUPS);
    expect(none).not.toHaveProperty("tolerances");
    expect(none).not.toHaveProperty("generalTolerance");
    expect(planPart("bracket.png", bracket, GROUPS)).not.toHaveProperty("tolerances");      // a reading made before tolerances were read
  });

  it("keeps what the drawing states as facts, and nothing a 3D model would be made from", () => {
    // A reading kept from an earlier version may still say what kind of image it is, how the outside looks and how the part is put
    // together: none of it goes with the part, as no model is built from a reading.
    const older = { ...bracket, shows: "shaded_picture", outerForm: { corners: "rounded", top: "domed", topEdge: null, taper: null, open: null }, sketch: { solids: [] } } as DrawingReading;
    const part = planPart("cover.png", older, GROUPS);
    for (const gone of ["shows", "form", "sketch", "sizeAssumed"]) expect(part).not.toHaveProperty(gone);
    expect(part).toMatchObject({ shape: bracket.shape, holes: bracket.holes });
    expect(part).not.toHaveProperty("model");                  // a drawing is never a part's 3D model
  });

  it("says the size a drawing states in words, and no size for a form a reading does not have", () => {
    expect(shapeSummary(bracket.shape, bracket.holes)).toBe("Block 120 × 60 × 12 mm, 6 holes");
    expect(shapeSummary(null, [])).toBe("No overall size on the drawing");
    // A chat kept from an earlier version may hold a hollow body with a wall, which the person stated for the model that was built.
    expect(shapeSummary({ kind: "shell", lengthMm: 200, widthMm: 150, heightMm: 100, wallMm: 2.5 } as never, [])).toBe("No overall size on the drawing");
  });
});

describe("what a plan still needs", () => {
  const read = planPart("bracket.png", bracket, GROUPS);
  if (!read) throw new Error("the test drawing is a drawing");
  /** The bracket with its own STEP file beside its drawing: the only way a drawn part has a 3D model. */
  const part = (over: Partial<PlanPart> = {}): PlanPart => ({ ...read, grade: "Aluminum, ANSI 6061", model: "bracket.step", ...over });
  const drawnOnly = (): PlanPart => { const { model: _model, ...drawn } = part(); return drawn; };
  const plan = (over: Partial<IntakePlan> = {}): IntakePlan =>
    ({ projectName: "Bracket", bomName: "From drawings", location: "India", annualVolume: null, batchSize: null, parts: [part()], cadFiles: [], ...over });

  it("costs a part that has its own CAD file, a process and a grade, and says which is missing otherwise", () => {
    expect(costable(part())).toEqual({ ok: true });
    expect(costable(part({ shape: null }))).toEqual({ ok: true });          // the size is the CAD file's: what the drawing states of it is not needed
    expect(costable(part({ processGroup: null }))).toEqual({ ok: false, why: "Choose the process to cost this part." });
    expect(costable(part({ grade: null }))).toEqual({ ok: false, why: "Choose the material grade to cost this part." });
  });

  it("never costs a part that has only a drawing or a picture, whatever size it states: no 3D model is made from one", () => {
    expect(modelled(part())).toBe(true);
    expect(modelled(drawnOnly())).toBe(false);
    expect(costable(drawnOnly())).toEqual({ ok: false, why: NO_CAD_FILE });
    expect(NO_CAD_FILE).toBe("It has no CAD file, so it has no 3D model and no cost: no model is made from a picture or a drawing. Add the part's STEP or Parasolid file to cost it.");
  });

  it("is ready with names and, when anything is to be costed, a place of manufacture", () => {
    expect(planBlockers(plan())).toEqual([]);
    expect(planBlockers(plan({ projectName: " ", location: "" }))).toEqual(["Give the project a name.", "Choose where the parts are made."]);
    expect(planBlockers(plan({ location: "", parts: [drawnOnly()] }))).toEqual([]);                        // nothing to cost: no location needed
    expect(planBlockers(plan({ parts: [], cadFiles: [] }))).toEqual(["Nothing to create: no part was read and no CAD file was added."]);
    expect(planBlockers(plan({ parts: [], cadFiles: ["a.step"], location: "" }))).toEqual([]);
    expect(planBlockers(plan({ parts: [part({ name: "" })] }))).toEqual(["Every part needs a name and a part number."]);
  });
});

describe("a drag over the page", () => {
  it("is the prompt's to take only when it carries files, not selected text or a link", () => {
    expect(carriesFiles(["Files"])).toBe(true);
    expect(carriesFiles(["text/uri-list", "Files"])).toBe(true);
    expect(carriesFiles(["text/plain", "text/html"])).toBe(false);
    expect(carriesFiles([])).toBe(false);
    expect(carriesFiles(undefined)).toBe(false);
  });
});

describe("namedAfter", () => {
  const part = (file: string, name: string): PlanPart => ({ file, name, partNumber: name, quantity: 1, materialRead: null, grade: null, processGroup: null, processReason: null, shape: null, holes: [], unsure: [] });
  const plan = (projectName: string, parts: PlanPart[], cadFiles: string[] = []): IntakePlan => ({ projectName, bomName: "Parts", location: "", annualVolume: null, batchSize: null, parts, cadFiles });

  it("names the project and the part after the chat when a picture left them with the file's name", () => {
    const named = namedAfter(plan("Pasted image 1", [part("Pasted image 1.png", "Pasted image 1")]), " Mirror Cover ");
    expect(named.projectName).toBe("Mirror Cover");
    expect(named.parts[0]?.name).toBe("Mirror Cover");
    expect(named.parts[0]?.file).toBe("Pasted image 1.png");
    // The name a picture was pasted under is no part number either: the part's name stands in.
    expect(named.parts[0]?.partNumber).toBe("Mirror Cover");
  });

  it("keeps a part number that a file was named by, and knows a file name that says nothing of the part", () => {
    const numbered = namedAfter(plan("BRKT-100", [part("BRKT-100.png", "BRKT-100")]), "Pump Bracket");
    expect(numbered.parts[0]).toMatchObject({ name: "Pump Bracket", partNumber: "BRKT-100" });
    for (const stem of ["Pasted image 1", "pasted_image_12", "image", "image copy 2", "IMG_2041", "Screenshot 2026-11-29 at 10.41.12", "photo (3)", "scan0001", "WhatsApp Image 2026-11-29 at 10.41.12", "DSC01234", "PXL_20261129_104112"]) {
      expect({ stem, nameless: namelessFile(stem) }).toEqual({ stem, nameless: true });
    }
    for (const stem of ["BRKT-100", "flange", "mirror cover", "housing rev2", "imager bracket", "A123"]) expect({ stem, nameless: namelessFile(stem) }).toEqual({ stem, nameless: false });
  });

  it("tells a long name of digits followed by a letter in linear time (CodeQL alert 36)", () => {
    const start = performance.now();
    expect(namelessFile(`image${"1".repeat(50_000)}x`)).toBe(false);
    expect(namelessFile(`image${"1".repeat(50_000)}`)).toBe(true);
    expect(performance.now() - start).toBeLessThan(500);
  });

  it("always names the project after the chat, and leaves a part name the drawing gave", () => {
    const given = plan("MOUNTING BRACKET", [part("a.png", "MOUNTING BRACKET")]);
    expect(namedAfter(given, "Pump Bracket")).toEqual({ ...given, projectName: "Pump Bracket" });
  });

  it("does not give several nameless parts one name, and does nothing without a title", () => {
    const two = plan("a", [part("a.png", "a"), part("b.png", "b")]);
    expect(namedAfter(two, "Two Covers")).toMatchObject({ projectName: "Two Covers", parts: [{ name: "a" }, { name: "b" }] });
    expect(namedAfter(two, null)).toBe(two);
    expect(namedAfter(two, "  ")).toBe(two);
    expect(namedAfter(plan("housing", [], ["housing.step"]), "Gearbox Housing").projectName).toBe("Gearbox Housing");
  });
});

