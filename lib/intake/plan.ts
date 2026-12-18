// The intake box's plan: what each dropped file is, what a drawing reading becomes as a part to create, and what is still missing
// before the project can be created. Pure: the box renders this and lib/intake/run.ts carries it out.
import type { DrawingHole, DrawingReading, DrawingShape, DrawingTolerance, ProcessFamily } from "@/lib/api/drawing-readings";
import type { WrittenAssemblyPlan } from "@/lib/api/intake-plans";
import { MESH_EXTENSIONS, NATIVE_CAD_FORMATS, PACKED_ARCHIVES, PARASOLID_EXTENSIONS, extensionOf, isPackedArchive, nativeCadFormat } from "@/lib/cad-uploads/upload-view";

export type IntakeFileKind = "drawing" | "cad";

/** What a dropped file is, by its name: a drawing is read by the vision model, a CAD file goes to the CAD import. Null: not taken. */
export function intakeFileKind(fileName: string): IntakeFileKind | null {
  const extension = fileName.toLowerCase().split(".").pop() ?? "";
  if (["png", "jpg", "jpeg", "webp", "gif", "pdf"].includes(extension)) return "drawing";
  if (["step", "stp", "zip", ...PARASOLID_EXTENSIONS, ...MESH_EXTENSIONS].includes(extension)) return "cad";
  return null;
}
/** What the box reads. */
const INTAKE_READS = [".png", ".jpg", ".jpeg", ".webp", ".gif", ".pdf", ".step", ".stp", ".zip", ...[...PARASOLID_EXTENSIONS, ...MESH_EXTENSIONS].map(extension => `.${extension}`)];
/**
 * What the file picker lets a person choose: what the box reads, and the CAD files and archives it is known not to read. Those are
 * left choosable on purpose. A file the picker greys out says nothing, and a person looking at a folder of parts takes it for a
 * fault; one that is chosen is answered with what it is and what to do instead (refusedFiles).
 */
export const INTAKE_ACCEPT = [...INTAKE_READS, ...Object.keys(NATIVE_CAD_FORMATS).map(extension => `.${extension}`), ...PACKED_ARCHIVES.map(extension => `.${extension}`)].join(",");

/**
 * What to tell the person of the files the box did not take, one line for each kind: a native CAD file is named by the system it
 * is from and sent to a STEP export, files of one format together; an archive that is not a zip is sent to one; anything else is
 * told what the box takes.
 */
export function refusedFiles(names: readonly string[]): string[] {
  const native = new Map<string, { format: string; extension: string; names: string[] }>();
  const archives: string[] = [], others: string[] = [];
  for (const name of names) {
    const format = nativeCadFormat(name), extension = extensionOf(name);
    if (format !== null) {
      const kind = native.get(extension) ?? { format, extension, names: [] };
      kind.names.push(name);
      native.set(extension, kind);
    } else if (isPackedArchive(name)) archives.push(name);
    else others.push(name);
  }
  const lines: string[] = [];
  for (const { format, extension, names: of } of native.values()) {
    lines.push(of.length === 1
      ? `${of[0] ?? ""} is ${/^(?:[aeiou]|nx\b)/i.test(format) ? "an" : "a"} ${format} file (.${extension}), not STEP, and is not read. Export it from your CAD system as STEP (AP242) and add that.`
      : `${of.length} files are ${format} (.${extension}), not STEP, and are not read: ${of.join(", ")}. Export them from your CAD system as STEP (AP242) and add those.`);
  }
  for (const name of archives) lines.push(`${name} is a .${extensionOf(name)} archive, which is not read. Unpack it and add a .zip of the STEP files.`);
  if (others.length > 0) lines.push(`Not taken: ${others.join(", ")}. The box takes PNG, JPEG, WebP, GIF and PDF drawings, STEP and Parasolid files and zips.`);
  return lines;
}

/** Whether an added file is a picture the page can show as it is (a PDF drawing and a CAD file are named instead). */
export function isPicture(fileName: string): boolean {
  return ["png", "jpg", "jpeg", "webp", "gif"].includes(fileName.toLowerCase().split(".").pop() ?? "");
}

const FILE_KIND_WORDS: Partial<Record<string, string>> = { zip: "CAD pack", step: "STEP model", stp: "STEP model", x_t: "Parasolid model", x_b: "Parasolid model", pdf: "PDF drawing" };

/**
 * What a file that is shown by its name is, under that name: its kind and its size ("CAD pack · ZIP · 4.2 MB"). A size of zero (a
 * file that came back with a kept chat without its bytes) is left out.
 */
export function fileFacts(fileName: string, bytes: number): string {
  const extension = fileName.includes(".") ? (fileName.toLowerCase().split(".").pop() ?? "") : "";
  const size = !Number.isFinite(bytes) || bytes <= 0 ? ""
    : bytes < 1024 ? `${Math.round(bytes)} B`
      : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB`
        : `${(bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
  return [FILE_KIND_WORDS[extension], extension.toUpperCase(), size].filter(Boolean).join(" · ");
}

/**
 * Whether a drag carries files (a DataTransfer's `types`), as opposed to selected text or a link: only then is it the prompt's to take.
 * The files themselves cannot be read until the drop.
 */
export function carriesFiles(types: readonly string[] | undefined | null): boolean {
  return types?.includes("Files") ?? false;
}

/**
 * One part the plan will create, from one drawing or from one CAD file. The person can change the name, the grade and the process
 * before creating. A part is shown and costed from its own CAD file (`model`) only: no 3D model is made from a picture or a drawing,
 * so a part with no CAD file is created with its drawing and what was read from it, and has no cost.
 */
export interface PlanPart {
  /** The drawing's file name: the part's key in the plan. */
  file: string;
  name: string;
  partNumber: string;
  quantity: number;
  /** The material as the drawing writes it. */
  materialRead: string | null;
  /** The material grade from the material database: needed for a cost. */
  grade: string | null;
  /** The app's process group: needed for a cost. */
  processGroup: string | null;
  /** The process of that group a written plan named ("Vacuum Casting"), which the part is then costed by; absent: the cost engine chooses. */
  process?: string | null;
  processReason: string | null;
  /** The overall size the drawing states, as a fact about the part. Nothing is built from it. */
  shape: DrawingShape | null;
  /**
   * The overall size is an estimate the person took (or skipped to) where the drawing does not state it: it is said with the part's
   * cost, and kept with the part as a point to check (`unsure`).
   */
  sizeEstimated?: true;
  /**
   * The tolerances the drawing states, and its general tolerance note, as read. They are kept with the part once it is created, and are
   * judged there against what makes each feature. Absent on a part with no drawing, or one read before tolerances were.
   */
  tolerances?: DrawingTolerance[];
  generalTolerance?: string | null;
  /** Every dimension the drawing shows, as its reader counted them; kept with the part for its inspection. */
  dimensionCount?: number | null;
  /**
   * The CAD file (STEP) that is this part's own 3D model, given beside its drawing (pairWithModels) or by itself (modelOnlyParts).
   * The part is analysed and costed from it, and the drawing is kept with it as its reference. Without one the part has no 3D model
   * and no cost.
   */
  model?: string;
  /** The hole callouts the drawing states, as facts about the part. */
  holes: DrawingHole[];
  /** What the reader could not read clearly, in its own words. */
  unsure: string[];
  /**
   * The part made earlier in this chat that this file is of. A 3D model of a part drawn before (matchEarlier) is costed with that
   * part's material and process. `attach`: the model is added to that part as its 3D model, and the part is costed again from it;
   * otherwise the model is a part of its own, in a BOM of its own (IntakePlan.newBom). A drawing of a part modelled before
   * (matchModelled) is always added to that part (`inBom.addDrawing`).
   */
  earlier?: { itemId: string; name: string; attach: boolean };
  /**
   * A part that is in a BOM already, with its files, costed again from the chat (Cost again): it is not created; its process is set
   * and it is analysed and costed where it is. Nothing is sent to it but its drawing, when this is the drawing of a part the chat made
   * from its 3D model before (`addDrawing`, matchModelled).
   */
  inBom?: {
    itemId: string;
    /** A part with only a drawing: it is sized from the drawing's overall form, asked for when the drawing gives none. */
    drawingOnly?: boolean;
    /** The plan's drawing (`file`) is added to the part as its drawing, with what was read from it, before it is costed again from its 3D model. */
    addDrawing?: true;
  };
}

const num = (v: number): string => String(Math.round(v * 100) / 100);

/**
 * The dimension a geometric tolerance is on, when its frame as written does not show it: "Ø6.2 mm". Empty when it shows it or is on
 * none, and for a size, which is its dimension.
 */
function dimensionOf(t: DrawingTolerance): string {
  if (t.kind !== "geometric" || t.nominalMm === null) return "";
  const shown = (t.stated.replace(/,/g, ".").match(/\d*\.?\d+/g) ?? []).some(figure => Number(figure) === t.nominalMm);
  return shown ? "" : `${t.diameter ? "Ø" : ""}${num(t.nominalMm)} mm`;
}

/** "Ø4.46 ±0.01 (×2)", "⌖ 0.05 A B (on Ø6.2 mm) (×4)": one tolerance as the drawing writes it, with its dimension and how many features carry it. */
export function toleranceAsWritten(t: DrawingTolerance): string {
  const on = dimensionOf(t);
  return `${t.stated}${on ? ` (on ${on})` : ""}${t.count > 1 ? ` (×${t.count})` : ""}`;
}

/**
 * "Ø4.46 ±0.01 (×2), flatness 0.05; general ISO 2768-mK. To check: position Ø0.05 A B": the tolerances a drawing states, each as written.
 * The ones the reader could not read clearly are named apart, for a person to check. Empty when the drawing states none.
 */
export function tolerancesSummary(reading: Pick<DrawingReading, "tolerances" | "generalTolerance">): string {
  const all = reading.tolerances ?? [];
  const clear = all.filter((t) => !t.unsure).map(toleranceAsWritten), unclear = all.filter((t) => t.unsure).map(toleranceAsWritten);
  const stated = [clear.join(", "), reading.generalTolerance ? `general ${reading.generalTolerance}` : ""].filter(Boolean).join("; ");
  return [stated, unclear.length > 0 ? `To check: ${unclear.join(", ")}` : ""].filter(Boolean).join(". ");
}

/** "Block 120 × 60 × 12 mm, 6 holes": the overall size and the holes a drawing states, in words. */
export function shapeSummary(shape: DrawingShape | null, holes: readonly DrawingHole[]): string {
  if (!shape) return "No overall size on the drawing";
  const count = holes.reduce((sum, h) => sum + h.count, 0);
  const holed = count === 0 ? "" : `, ${count} ${count === 1 ? "hole" : "holes"}`;
  if (shape.kind === "block") return `Block ${num(shape.lengthMm)} × ${num(shape.widthMm)} × ${num(shape.heightMm)} mm${holed}`;
  if (shape.kind === "sheet") return `Sheet ${num(shape.lengthMm)} × ${num(shape.widthMm)} mm, ${num(shape.thicknessMm)} mm thick${holed}`;
  // A chat kept from an earlier version may hold a form a reading no longer has: it is told as no size, never read as a turned part.
  if ((shape.kind as string) !== "turned" || !Array.isArray(shape.segments) || shape.segments.length === 0) return "No overall size on the drawing";
  const length = shape.segments.reduce((sum, s) => sum + s.lengthMm, 0);
  const largest = Math.max(...shape.segments.map(s => s.diameterMm));
  return `Turned, ⌀${num(largest)} × ${num(length)} mm in ${shape.segments.length} ${shape.segments.length === 1 ? "step" : "steps"}`
    + `${shape.boreDiameterMm ? `, ⌀${num(shape.boreDiameterMm)} bore` : ""}${holed}`;
}

/**
 * The groups a drawing's process family means, the one a part is given first. A machined part is Stock Machining (the Machining group
 * is its route, and is not offered: lib/features/process-group.ts). Casting has several (sand, die, investment): the person chooses.
 */
const GROUPS_OF_FAMILY: Partial<Record<ProcessFamily, readonly string[]>> = {
  machining: ["Stock Machining", "Machining"], sheet_metal: ["Sheet Metal"], forging: ["Forging"], plastic_molding: ["Plastic Molding"],
};

/** The process group of the app's catalog that a drawing's process family means; null when the catalog has none of them. */
export function processGroupFor(family: ProcessFamily | undefined, groups: readonly string[]): string | null {
  return (family ? GROUPS_OF_FAMILY[family] ?? [] : []).find(group => groups.includes(group)) ?? null;
}

/** A file's name without its ending: what a part or a project is called when nothing better is known. */
export const stemOf = (file: string): string => file.replace(/\.[^.]+$/, "");

/**
 * The plan named as the chat is. `title` is the chat's given name ("Mirror Cover"), made by the AI from the prompt: it always names
 * the project (the prompt itself is the project's description, never its name). It names the part too when exactly one part had only
 * its file's name, as a picture names no part ("Pasted image 1"); with several, one name would not tell them apart.
 */
export function namedAfter(plan: IntakePlan, title: string | null): IntakePlan {
  const name = title?.trim() ?? "";
  if (name === "") return plan;
  // A STEP's file name is the part's name as its maker gave it, not a picture's nameless one: a part that is only its model keeps it.
  const nameless = plan.parts.filter(p => p.name === stemOf(p.file) && !modelOnly(p));
  const only = nameless.length === 1 ? nameless[0] : undefined;
  return {
    ...plan,
    projectName: name,
    // A part number that is only the name a picture was pasted or photographed under is not a part number: the part's name stands in.
    parts: plan.parts.map(p => (p === only ? { ...p, name, ...(p.partNumber === stemOf(p.file) && namelessFile(p.partNumber) ? { partNumber: name } : {}) } : p)),
  };
}

/**
 * A camera's, a phone's or a clipboard's name for a picture, then only separators, digits, "copy" and "at" after it. Each of those
 * starts with its own character, so the tail is matched in one pass: the pattern this replaced nested a run of digits inside a
 * repeated group, and a name of many digits followed by a letter took time doubling with each digit.
 */
const NAMELESS_FILE = /^(?:pasted[ _-]?image|image|img|screenshot|screen[ _-]?shot|photo|picture|scan|untitled|whatsapp[ _-]?image|dsc|pxl)(?:[ _.()\d-]|copy|at)*$/i;

/** True for a file name that says nothing of the part: a pasted, photographed or scanned picture ("Pasted image 1", "IMG_2041", "image copy 2"). */
export function namelessFile(stem: string): boolean {
  return NAMELESS_FILE.test(stem.trim());
}

/** A reading as a part of the plan. Null when the file is not a drawing of a part. */
export function planPart(file: string, reading: DrawingReading, groups: readonly string[]): PlanPart | null {
  if (!reading.isDrawing) return null;
  const stem = stemOf(file);
  return {
    file,
    name: reading.partName ?? stem,
    partNumber: reading.partNumber ?? stem,
    quantity: reading.quantity ?? 1,
    materialRead: reading.material,
    grade: null,
    ...((reading.tolerances?.length ?? 0) > 0 ? { tolerances: reading.tolerances } : {}),
    ...(reading.generalTolerance ? { generalTolerance: reading.generalTolerance } : {}),
    ...(reading.dimensionCount ? { dimensionCount: reading.dimensionCount } : {}),
    processGroup: processGroupFor(reading.process?.family, groups),
    processReason: reading.process?.reason ?? null,
    shape: reading.shape,
    holes: reading.holes,
    unsure: reading.unsure,
  };
}

export interface IntakePlan {
  projectName: string;
  /** What the person wrote when the job was started: the project's description (its name is the chat's title). */
  projectDescription?: string;
  bomName: string;
  /** Where the parts are made: the scenario every part is costed in. */
  location: string;
  /** The region of that country the parts are costed in, by its key (start-in.ts); left out or "": the country's default region. */
  region?: string;
  /** That region as it is shown ("Hosur (Tamil Nadu)"). */
  regionName?: string;
  annualVolume: number | null;
  /** For how many years the parts are made: tooling is spread over it. Left out or null: the engine's own. */
  productionLifeYears?: number | null;
  batchSize: number | null;
  parts: PlanPart[];
  /** STEP files and zips, imported into the BOM as they are. */
  cadFiles: string[];
  /**
   * A CAD file read before anything was created (cad-uploads, held) and planned by the planner: on Create it is put in the BOM, and
   * each of its parts is costed as `plan` says. Null `plan` until the planner has written one.
   */
  assembly?: { file: string; uploadId: string; plan: WrittenAssemblyPlan | null };
}

/** Whether a part has its own CAD file (STEP or Parasolid): the 3D model it is shown and costed from. */
export const hasOwnCad = (part: Pick<PlanPart, "model">): boolean => part.model !== undefined;

/**
 * Whether a part with no CAD file is costed from its drawing: the drawing dimensions its overall form, so the analysis works its
 * volume and surface area out from the stated sizes and holes. No 3D model is made from a drawing.
 */
export const fromDrawing = (part: Pick<PlanPart, "model" | "shape" | "inBom">): boolean =>
  part.model === undefined && part.shape != null && (part.inBom === undefined || part.inBom.drawingOnly === true);

/**
 * Whether a part has the sizes it is costed from: its own CAD file, a drawing that dimensions its form (`fromDrawing`), or the files of
 * a part that is in a BOM already (`inBom`).
 */
export const sized = (part: Pick<PlanPart, "model" | "shape" | "inBom">): boolean => hasOwnCad(part) || fromDrawing(part) || (part.inBom !== undefined && !part.inBom.drawingOnly);

/** Why a part with no CAD file and no stated overall size has no cost, and what to do about it. */
export const NO_CAD_FILE = "It has no CAD file, and its overall size was neither on its drawing nor given, so its volume and surface area cannot be worked out and it has no cost. Cost it again to give its size, or add the part's STEP or Parasolid file.";

const stemOfFile = (name: string): string => name.replace(/\.[^.]+$/, "");
/** A name with everything but its letters and figures taken out, in small letters: "Back cover" and "BACK-COVER" are the same name. */
const nameKey = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, "");

/**
 * Gives each drawn part the STEP file that is its own 3D model, when the person added one: a drawing and the model of the same part
 * are one part, not two. A model is a part's own when its file is named as the part, as its part number or as its drawing; and one
 * drawing and one model that are left over are the 2D and the 3D of one part. Only a STEP file of one part is given (`onePart`): a
 * zip and an assembly hold several parts and are imported as they are. A file that was given to a part is taken out of the CAD
 * files, so it is not imported a second time.
 */
export function pairWithModels(parts: readonly PlanPart[], cadFiles: readonly string[], onePart: (file: string) => boolean): { parts: PlanPart[]; cadFiles: string[] } {
  const free = cadFiles.filter(name => /\.(step|stp)$/i.test(name) && onePart(name));
  const given = new Map<string, string>();
  const take = (part: PlanPart, model: string): void => { given.set(part.file, model); free.splice(free.indexOf(model), 1); };
  for (const part of parts) {
    const names = [part.name, part.partNumber, stemOfFile(part.file)].map(nameKey).filter(name => name.length >= 3);
    const own = free.find(model => {
      const named = nameKey(stemOfFile(model));
      // the same name, or one within the other when both are long enough to be a name and not a chance of letters
      return named.length >= 3 && names.some(name => name === named || (Math.min(name.length, named.length) >= 5 && (name.includes(named) || named.includes(name))));
    });
    if (own !== undefined) take(part, own);
  }
  const alone = parts.filter(part => !given.has(part.file));
  const [left] = free;
  if (alone.length === 1 && alone[0] && free.length === 1 && left !== undefined) take(alone[0], left);
  const taken = new Set(given.values());
  return {
    parts: parts.map(part => { const model = given.get(part.file); return model === undefined ? part : { ...part, model }; }),
    cadFiles: cadFiles.filter(name => !taken.has(name)),
  };
}

/**
 * The STEP files of one part each that no drawing is of (what pairWithModels left over), made parts of their own: each is the part's
 * own 3D model (`file` and `model` are both its name), costed from it once its process and grade are chosen, as a STEP of a part with
 * its drawing is. Before, such a file beside drawings was only imported, and never costed. A zip or an assembly stays a file to
 * import as it is.
 */
export function modelOnlyParts(cadFiles: readonly string[], onePart: (file: string) => boolean): { parts: PlanPart[]; cadFiles: string[] } {
  const own = cadFiles.filter(name => /\.(step|stp)$/i.test(name) && onePart(name));
  const parts = own.map((name): PlanPart => {
    const stem = stemOfFile(name).trim() || name;
    return { file: name, model: name, name: stem, partNumber: stem, quantity: 1, materialRead: null, grade: null, processGroup: null, processReason: null, shape: null, holes: [], unsure: [] };
  });
  return { parts, cadFiles: cadFiles.filter(name => !own.includes(name)) };
}

/** Whether the part is only its own 3D model, with no drawing (modelOnlyParts): its file is that model. */
export const modelOnly = (part: Pick<PlanPart, "file" | "model">): boolean => part.model !== undefined && part.model === part.file;

/** A part this chat made before, as its BOM holds it: what a 3D model or a drawing of it sent later is costed with. */
export interface EarlierPart {
  itemId: string;
  name: string;
  partNumber: string;
  /** Whether the part holds a 3D model, and a drawing. */
  has3d: boolean;
  has2d: boolean;
  grade: string | null;
  processGroup: string | null;
  location: string | null;
  annualVolume: number | null;
  productionLifeYears: number | null;
}

/** A revision at the end of a file or part name ("-R2", "_rev B", " Rev.03"): the same part, drawn or modelled again. */
const REVISION = /[\s_.-]+(?:rev(?:ision)?[\s_.-]*[0-9a-z]{1,3}|r[0-9]{1,3})$/i;
const withoutRevision = (text: string): string => text.trim().replace(REVISION, "");

/**
 * Gives each 3D model that is a part of its own (modelOnlyParts) the part costed earlier in this chat that it is of: the same name or
 * part number as its file, a revision at the end of either set aside ("GEN-P01-R2.step" is part "GEN-P01"). The same name is taken
 * first; else one name within the other, the longest such name, when both are long enough to be a name. Each earlier part is given
 * once. A model given one is costed with its material and process; `attach`: it is added to that part as its 3D model.
 */
export function matchEarlier(parts: readonly PlanPart[], earlier: readonly EarlierPart[], attach: boolean): PlanPart[] {
  // Only a part costed with a material and a process has them to give: an uncosted part of the same name (a model imported before
  // and never costed) would leave the model's material to be asked again.
  const find = finderAmong(earlier.filter(p => p.grade !== null && p.processGroup !== null));
  return parts.map(part => {
    if (!modelOnly(part) || part.model === undefined) return part;
    const of = find([stemOfFile(part.model)]);
    if (!of) return part;
    return {
      ...part, name: attach ? of.name : part.name, grade: part.grade ?? of.grade, processGroup: part.processGroup ?? of.processGroup,
      earlier: { itemId: of.itemId, name: of.name, attach },
    };
  });
}

/**
 * Finds, among parts the chat made before, the one some names are of: the same name or part number, a revision at the end of either
 * set aside. The same name is taken first; else one name within the other, the longest such name, when both are long enough to be a
 * name. Each earlier part is given once.
 */
function finderAmong(earlier: readonly EarlierPart[]): (names: readonly string[]) => EarlierPart | undefined {
  const keysOf = (names: readonly string[]): string[] => [...new Set(names.flatMap(t => [t, withoutRevision(t)]).map(nameKey).filter(k => k.length >= 3))];
  const taken = new Set<string>();
  return names => {
    const own = keysOf(names);
    const free = earlier.filter(p => !taken.has(p.itemId));
    let found = free.find(p => keysOf([p.partNumber, p.name]).some(k => own.includes(k)));
    if (!found) {
      let longest = 0;
      for (const p of free) {
        for (const k of keysOf([p.partNumber, p.name])) {
          const within = own.some(o => Math.min(o.length, k.length) >= 5 && (o.includes(k) || k.includes(o)));
          if (within && k.length > longest) { found = p; longest = k.length; }
        }
      }
    }
    if (found) taken.add(found.itemId);
    return found;
  };
}

/**
 * Gives each drawing that came with no 3D model the part this chat made before from its 3D model, when it is the drawing of that part:
 * the same name or part number, as the drawing states them or as its file is called, on a part that holds a model and no drawing yet.
 * The drawing is then that part's drawing, not a second part costed from the drawing's sizes: it is added to the part (`inBom.addDrawing`),
 * and the part is costed again from its 3D model, with the material and process it was costed with.
 */
export function matchModelled(parts: readonly PlanPart[], earlier: readonly EarlierPart[]): PlanPart[] {
  const find = finderAmong(earlier.filter(p => p.has3d && !p.has2d));
  return parts.map(part => {
    if (hasOwnCad(part) || part.inBom !== undefined) return part;
    const of = find([part.partNumber, part.name, stemOfFile(part.file)]);
    if (!of) return part;
    return {
      ...part, name: of.name, grade: part.grade ?? of.grade, processGroup: of.processGroup ?? part.processGroup,
      earlier: { itemId: of.itemId, name: of.name, attach: true }, inBom: { itemId: of.itemId, addDrawing: true },
    };
  });
}

/** Whether the person's words ask for what they send now to be kept apart from the parts made before ("as a separate part", "in a new BOM"). */
export const keepsApart = (note: string): boolean => /\b(separate|separately|apart|alone|own bom|new bom|another bom)\b/.test(note.toLowerCase());

/**
 * Whether the person's words ask for the 3D models to be added to the parts drawn before ("add this 3D also in the 2D", "match these
 * models with the drawings"), and not quoted apart from them.
 */
export function addsToDrawn(note: string): boolean {
  const said = note.toLowerCase();
  if (keepsApart(note)) return false;
  const toDrawn = /\b(2d|2-d|drawings?|drawn|existing parts?|same bom|first bom|earlier parts?)\b/.test(said);
  return toDrawn && /\b(add|adds|adding|attach|match|merge|combine|link|put|pair|join|with|into)\b/.test(said);
}

/** What a cost is worked out with besides the part itself: where it is made, how many a year, for how long, in what batches. */
export type Job = Pick<IntakePlan, "location" | "region" | "regionName" | "annualVolume" | "productionLifeYears" | "batchSize">;
export const jobOf = ({ location, region, regionName, annualVolume, productionLifeYears, batchSize }: IntakePlan): Job => ({
  location, ...(region ? { region } : {}), ...(regionName ? { regionName } : {}), annualVolume, ...(productionLifeYears != null ? { productionLifeYears } : {}), batchSize,
});

/** Whether a part of the plan will be costed, and if not, why. A part with no CAD file is still created, with its drawing. */
export function costable(part: PlanPart): { ok: true } | { ok: false; why: string } {
  if (!sized(part)) return { ok: false, why: NO_CAD_FILE };
  if (!part.processGroup) return { ok: false, why: "Choose the process to cost this part." };
  if (!part.grade) return { ok: false, why: "Choose the material grade to cost this part." };
  return { ok: true };
}

/** What stops the plan from being created, in the order the person meets it. Empty: ready. */
export function planBlockers(plan: IntakePlan): string[] {
  const blockers: string[] = [];
  if (!plan.projectName.trim()) blockers.push("Give the project a name.");
  if (!plan.bomName.trim()) blockers.push("Give the BOM a name.");
  if (plan.parts.length === 0 && plan.cadFiles.length === 0) blockers.push("Nothing to create: no part was read and no CAD file was added.");
  if (plan.parts.some(p => !p.name.trim() || !p.partNumber.trim())) blockers.push("Every part needs a name and a part number.");
  if (plan.parts.some(p => sized(p) && p.processGroup && p.grade) && !plan.location) blockers.push("Choose where the parts are made.");
  return blockers;
}
