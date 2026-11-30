import { spendingAi } from "@/lib/ai/usage-events";
import { apiClient } from "@/lib/api/client";

export type ProcessFamily = "machining" | "sheet_metal" | "casting" | "forging" | "plastic_molding" | "other";

/** The overall form of the part, in millimetres. */
export type DrawingShape =
  | { kind: "block"; lengthMm: number; widthMm: number; heightMm: number }
  | { kind: "turned"; segments: { diameterMm: number; lengthMm: number }[]; boreDiameterMm: number | null }
  | { kind: "sheet"; lengthMm: number; widthMm: number; thicknessMm: number }
  /** A hollow part open on one side (a cover, a cap, a housing). Not read off a drawing: the person says a part is hollow and its wall. */
  | { kind: "shell"; lengthMm: number; widthMm: number; heightMm: number; wallMm: number };

/** One hole specification and how many holes have it. depthMm null is a through hole. */
export interface DrawingHole { diameterMm: number; depthMm: number | null; count: number; thread: string | null }

/**
 * How the outside of a moulded or cast body looks, as far as the picture shows it (backend part-program.ts): what a box of the same
 * overall size does not say. A field the picture does not show is null. It holds no size.
 */
export interface OuterForm {
  corners: "sharp" | "rounded" | "very_rounded" | null;
  top: "flat" | "domed" | null;
  topEdge: "sharp" | "rounded" | null;
  taper: "none" | "slight" | "strong" | null;
  open: "bottom" | "top" | null;
}

/**
 * How a part is put together, as the file shows it (backend part-sketch.ts): boxes and cylinders joined into one body ("add") and
 * cut out of it ("cut"), each by the two corners of the space it takes. The numbers are in the reader's own units (a picture gives
 * proportions, never sizes): the model that is built is fitted to the overall size the person or the drawing states.
 */
export interface SketchSolid {
  op: "add" | "cut"; kind: "box" | "cylinder"; axis: "x" | "y" | "z";
  lo: [number, number, number]; hi: [number, number, number];
  /** The radius of a box's rounded upright edges, in the same units. */
  corner: number;
  /** What it is, in the reader's words: "boss", "corner hole". */
  what: string;
}
export interface PartSketch { solids: SketchSolid[] }

/** What the vision model read off a drawing (backend drawing-reading.ts). A value the drawing does not state is null. */
export interface DrawingReading {
  isDrawing: boolean;
  /**
   * Whether the file is a line drawing (views, dimensions, a title block) or a shaded picture of the part itself. Null when it could
   * not be told; absent in a reading kept from before it was read.
   */
  shows?: "line_drawing" | "shaded_picture" | null;
  partName: string | null;
  partNumber: string | null;
  revision: string | null;
  material: string | null;
  units: "mm" | "inch" | null;
  quantity: number | null;
  process: { family: ProcessFamily; reason: string } | null;
  shape: DrawingShape | null;
  /** Absent in a reading kept from before it existed. */
  outerForm?: OuterForm | null;
  /** How the part is put together, when that was made out. Absent in a reading kept from before it existed. */
  sketch?: PartSketch | null;
  holes: DrawingHole[];
  tightestToleranceMm: number | null;
  surfaceFinishRaUm: number | null;
  notes: string[];
  /** Every value the model could not read clearly or had to interpret. */
  unsure: string[];
}

export interface DrawingReadingResult { fileName: string; model: string; reading: DrawingReading }

/** The simple solid built from a reading's form and holes (backend drawing-solids.service.ts). */
export interface DrawingSolid {
  fileName: string;
  stepBase64: string;
  volumeMm3: number;
  surfaceAreaMm2: number;
  boundingBox: { length: number; width: number; height: number; diagonal: number };
  holesPlaced: number;
  holesLeftOut: number;
  /**
   * Set when the body was built from what the picture shows and not as a plain box (put together from the bodies and cuts that
   * were seen, or rounded, domed and tapered as it looks): what was assumed for it, and what could not be built as asked.
   */
  form?: { assumptions: string[]; notes: string[] };
}

/**
 * One answer to a question asked on the New page (backend intake-answers.service.ts). `lookups` is what was looked up in the
 * organization's Master Data to answer, one line each. A figure in the answer is one a lookup returned; it never works out a part's cost.
 */
export interface IntakeAnswer { answer: string; model: string; fileName: string | null; lookups: string[] }

/** A choice the model picked from a list it was given, and why (backend intake-pick.ts). Always one of the choices sent. */
export interface IntakePick { choice: string; why: string }
/**
 * What the person's own words already state that a cost needs (backend intake-brief.ts): each value only when stated, else null.
 * `location` is one of the places sent; `sizeMm` is length, width and height, the largest first.
 */
export interface IntakeBrief {
  annualVolume: number | null; productionLifeYears: number | null; location: string | null; wallMm: number | null; sizeMm: [number, number, number] | null;
  /** How the part is made, when the person's own words say so. Absent in a brief kept from before it was read. */
  process?: Exclude<ProcessFamily, "other"> | null;
}
export const NO_BRIEF: IntakeBrief = { annualVolume: null, productionLifeYears: null, location: null, wallMm: null, sizeMm: null, process: null };

/** What a pick is asked for: a part's likely process, material grades, wall thickness, yearly quantity or production life, or the listed answer a person's own words mean. */
export type IntakePickRequest =
  | { purpose: "process" | "material" | "wall" | "volume" | "life" | "size"; choices: string[]; part: { name: string; processGroup: string; materialRead: string; seen: string; note: string; size?: string } }
  | { purpose: "answer"; choices: string[]; question: string; said: string };

export const drawingReadingsApi = {
  /** POST /drawing-readings: one drawing (image or PDF) read by the vision model. Spends the caller's AI budget. */
  read: (file: File, note?: string) => {
    const form = new FormData();
    form.append("file", file);
    if (note?.trim()) form.append("note", note.trim());
    return spendingAi(apiClient.uploadFiles<DrawingReadingResult>("/drawing-readings", form, { timeout: 240_000 }));   // a dense drawing takes the reader up to three minutes
  },
  /** POST /intake-answers: one question, about the attached drawing or picture when there is one. Spends the caller's AI budget. */
  ask: (question: string, file?: File, picked: readonly { id: string; name: string }[] = []) => {
    const form = new FormData();
    form.append("question", question);
    if (file) form.append("file", file);
    // BOMs and parts of the person's own work to compare with: the answer reads them as the person (read_your_work).
    if (picked.length > 0) form.append("picked", JSON.stringify(picked));
    return spendingAi(apiClient.uploadFiles<IntakeAnswer>("/intake-answers", form, { timeout: 150_000 }));
  },
  /** POST /intake-picks: up to three likely materials, or the answer the person's words mean (a few when they could mean several); none is a valid answer. Spends the caller's AI budget. */
  pick: (body: IntakePickRequest) =>
    spendingAi(apiClient.post<{ picks: IntakePick[]; model: string }>("/intake-picks", body, { timeout: 75_000, retry: false })),
  /** POST /intake-briefs: what the person's words state that a cost needs (quantity, life, place, wall, size). Spends the caller's AI budget. */
  brief: (body: { said: string; places: string[] }) =>
    spendingAi(apiClient.post<{ brief: IntakeBrief; model: string }>("/intake-briefs", body, { timeout: 40_000, retry: false })),
  /** POST /intake-titles: two words that name a chat, from what was sent and what the drawing shows. Spends the caller's AI budget. */
  title: (body: { said: string; about: string }) =>
    spendingAi(apiClient.post<{ title: string; model: string }>("/intake-titles", body, { timeout: 40_000, retry: false })),
  /** POST /drawing-solids: the STEP of the solid a reading describes. */
  solid: (body: { shape: DrawingShape; holes: DrawingHole[]; name: string; form?: OuterForm; sketch?: PartSketch }) =>
    apiClient.post<DrawingSolid>("/drawing-solids", body, { timeout: 90_000, retry: false }),
};
