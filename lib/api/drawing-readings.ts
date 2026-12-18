import { aiSubjectHeaders } from "@/lib/ai/subject";
import { spendingAi } from "@/lib/ai/usage-events";
import { BFF_PATH } from "@/lib/api/bff";
import { apiClient } from "@/lib/api/client";
import { sseFrames } from "@/lib/workspace/sse";

export type ProcessFamily = "machining" | "sheet_metal" | "casting" | "forging" | "plastic_molding" | "other";

/** The overall form of the part as its drawing dimensions it, in millimetres. A fact about the part: no 3D model is made from it. */
export type DrawingShape =
  | { kind: "block"; lengthMm: number; widthMm: number; heightMm: number }
  | { kind: "turned"; segments: { diameterMm: number; lengthMm: number }[]; boreDiameterMm: number | null; boreDepthMm?: number | null }
  | { kind: "sheet"; lengthMm: number; widthMm: number; thicknessMm: number };

/** The face a hole or feature is machined from (backend drawing-reading.ts DRAWING_FACES). */
export type DrawingFace = "top" | "bottom" | "front" | "back" | "left" | "right" | "axis";

/** One hole specification and how many holes have it. depthMm null is a through hole. face null: the drawing does not show it. */
export interface DrawingHole { diameterMm: number; depthMm: number | null; count: number; thread: string | null; face?: DrawingFace | null }

/** A machined feature beyond the overall form and the holes (reader 4). A size the drawing does not give is null. */
export interface DrawingFeature {
  kind: "pocket" | "bore" | "slot" | "step" | "keyway" | "flat" | "groove" | "other";
  face: DrawingFace | null;
  lengthMm: number | null;
  widthMm: number | null;
  depthMm: number | null;
  through: boolean;
  cornerRadiusMm: number | null;
  count: number;
  stated: string;
  unsure: boolean;
}

/** What the drawing leaves open that changes the machining, with the reader's options and the one it recommends (reader 4). */
export interface DrawingQuestion { question: string; options: { label: string; reason: string }[]; recommended: number }

/**
 * One tolerance a drawing states, on a dimension (size) or in a feature control frame (geometric), as the reader read it (backend
 * drawing-reading.ts). `bandMm` is a size's tolerance width (±0.01 is 0.02) or a geometric tolerance's zone. `unsure`: the reader could
 * not read it clearly, so a person checks it and nothing is decided by it.
 */
export interface DrawingTolerance {
  kind: "size" | "geometric";
  stated: string;
  characteristic: string | null;
  nominalMm: number | null;
  diameter: boolean;
  bandMm: number | null;
  fit: string | null;
  count: number;
  unsure: boolean;
}

/**
 * What the vision model read off a drawing or a picture (backend drawing-reading.ts). A value the drawing does not state is null.
 * A reading is facts about the part, kept with it: a part is shown and costed from its own CAD file only.
 */
export interface DrawingReading {
  isDrawing: boolean;
  partName: string | null;
  partNumber: string | null;
  revision: string | null;
  material: string | null;
  units: "mm" | "inch" | null;
  quantity: number | null;
  process: { family: ProcessFamily; reason: string } | null;
  shape: DrawingShape | null;
  holes: DrawingHole[];
  /** The machined features and the open questions (reader 4). Absent from a server older than they are. */
  features?: DrawingFeature[];
  questions?: DrawingQuestion[];
  tightestToleranceMm: number | null;
  /** Every tolerance the drawing states, and its general tolerance note as written. Absent from a reading made before they were read. */
  tolerances?: DrawingTolerance[];
  generalTolerance?: string | null;
  /** Every dimension the drawing shows, as the reader counted them (reader 8). Absent or null: not counted. */
  dimensionCount?: number | null;
  surfaceFinishRaUm: number | null;
  /** The weight (grams) and the finish the drawing states, as written. Absent from a server older than they are. */
  weightG?: number | null;
  finish?: string | null;
  notes: string[];
  /** Every value the model could not read clearly or had to interpret. */
  unsure: string[];
}

export interface DrawingReadingResult { fileName: string; model: string; reading: DrawingReading }

/**
 * One answer to a question asked on the New page (backend intake-answers.service.ts). `lookups` is what was looked up in the
 * organization's Master Data to answer, one line each. A figure in the answer is one a lookup returned; it never works out a part's cost.
 */
export interface IntakeAnswer {
  answer: string; model: string; fileName: string | null; lookups: string[]; notRead?: string[]; report?: AskReport;
  /** The processes it suggested for the attached parts: a review in the chat, whose OK creates the parts and costs them. */
  processes?: ProcessReview;
}

/**
 * One process a part could be made by, and what in the part it rests on (backend process-options.ts). `available` is false for a
 * process this installation does not cost: it is shown, and cannot be chosen.
 */
export interface ProcessOption {
  processGroup: string; why: string; available: boolean;
  /** What the part's drawing says of making it this way, worked by code from the capability tables (backend process-dfm.ts); absent with no read drawing. */
  dfm?: OptionDfm;
}
/** An option's DFM: the counts, the most severe findings, the checks only the 3D model answers, and how much the drawing leaves open. */
export interface OptionDfm {
  critical: number; major: number; minor: number;
  issues: { severity: "critical" | "major" | "minor"; title: string; recommendation: string }[];
  unavailable: number;
  missing: number;
}
/** A part's drawing reading as the page holds it, sent with the review so each process is judged against it (by the part's file). */
export interface PartReadingForReview {
  ref: string;
  reading: { material: string | null; shape: DrawingShape | null; holes: DrawingHole[]; tolerances: DrawingTolerance[]; generalTolerance: string | null; unsure: string[] };
}
/**
 * One part, or several made alike, with up to four processes that could make it, the recommended one first. `refs` name the parts as
 * they were given (a CAD file's part keys, or file names); `understood` is what the part is, from its drawing and its 3D model.
 */
export interface ProcessSuggestion { part: string; refs: string[]; understood: string; options: ProcessOption[] }
/** The processes of every part of one upload, for the person to review and approve once. */
export interface ProcessReview { suggestions: ProcessSuggestion[]; sources: { title: string; url: string }[] }
/** What is known about a part when a pick is asked for. */
export interface IntakePartFacts { name: string; processGroup: string; materialRead: string; seen: string; note: string; size?: string }
/** `review`: null when none could be made (the build then asks about each part's process). */
export interface IntakeProcessOptions { review: ProcessReview | null; model: string; lookups: string[]; notRead: string[] }

/** A report Ask wrote beside its answer (backend ask-report.ts): drawn as text and a table, copied and downloaded; never as HTML. */
export interface AskReport {
  title: string;
  sections: { heading: string; paragraphs: string[]; table?: { columns: string[]; rows: string[][] } }[];
  sources: { title: string; url: string }[];
}

/** A choice the model picked from a list it was given, and why (backend intake-pick.ts). Always one of the choices sent. */
export interface IntakePick { choice: string; why: string }
/** An overall size a part most likely has, estimated from a drawing that does not dimension it, written as a size is typed ("120 x 80 x 40 mm"). */
export interface DrawingSizeEstimate { size: string; why: string }
/**
 * What the person's own words already state that a cost needs (backend intake-brief.ts): each value only when stated, else null.
 * `location` is one of the places sent.
 */
export interface IntakeBrief {
  annualVolume: number | null; productionLifeYears: number | null; location: string | null;
  /** How the part is made, when the person's own words say so. Absent in a brief kept from before it was read. */
  process?: Exclude<ProcessFamily, "other"> | null;
}
export const NO_BRIEF: IntakeBrief = { annualVolume: null, productionLifeYears: null, location: null, process: null };

/**
 * What a pick is asked for: a part's likely process, material grades, yearly quantity or production life; the listed answer a person's
 * own words mean ("answer"); or, for a question answered with a value (a size, a number), those words written in the form the page
 * reads ("meant": `choices` are the answers that were offered, `form` how an answer is read). `recommended`: the answer the question
 * recommended, taken when the words leave the choice to the page ("you decide").
 */
export type IntakePickRequest =
  | { purpose: "process" | "material" | "volume" | "life"; choices: string[]; part: IntakePartFacts }
  | { purpose: "answer"; choices: string[]; question: string; said: string; recommended?: string }
  | { purpose: "meant"; choices: string[]; question: string; said: string; recommended?: string; form: string };

const READ_REFUSALS: Record<number, string> = {
  401: "You are signed out. Sign in again.", 413: "This drawing is too large to read.", 415: "This file is not a drawing or a picture.",
  429: "Too many requests just now. Try again in a moment.", 503: "The AI is not available just now.",
};

/** Every call here spends AI, and says what on: the chat of the New page it was sent in, and the BOM that chat has made (lib/ai/subject.ts). */
export const drawingReadingsApi = {
  /** POST /drawing-readings: one drawing (image or PDF) read by the vision model. Spends the caller's AI budget. */
  read: (file: File, note?: string) => {
    const form = new FormData();
    form.append("file", file);
    if (note?.trim()) form.append("note", note.trim());
    return spendingAi(apiClient.uploadFiles<DrawingReadingResult>("/drawing-readings", form, { timeout: 600_000, headers: aiSubjectHeaders() }));   // one sheet takes the reader up to three minutes; a drawing of many sheets is read sheet by sheet (about five minutes for ten)
  },
  /**
   * POST /drawing-readings/sizes: the overall size the part on a drawing most likely has, when the drawing does not dimension it: up to
   * three, the likeliest first; none is a valid answer. Spends the caller's AI budget.
   */
  sizes: (file: File, note?: string) => {
    const form = new FormData();
    form.append("file", file);
    if (note?.trim()) form.append("note", note.trim());
    return spendingAi(apiClient.uploadFiles<{ sizes: DrawingSizeEstimate[]; model: string }>("/drawing-readings/sizes", form, { timeout: 240_000, headers: aiSubjectHeaders() }));
  },
  /** POST /drawing-readings/parts/:id/sizes: the same estimates for a part in a BOM, from the drawing stored with it. Spends the caller's AI budget. */
  partSizes: (itemId: string) =>
    spendingAi(apiClient.post<{ sizes: DrawingSizeEstimate[]; model: string }>(`/drawing-readings/parts/${itemId}/sizes`, undefined, { timeout: 240_000, retry: false, headers: aiSubjectHeaders() })),
  /**
   * POST /drawing-readings/streams: the same reading, followed as it is made. `onThought` gets each piece of the model's summarized
   * reasoning as it is written (what it looked at, what it made of it); the promise ends with the reading. Spends the caller's AI budget.
   * `left` ends the request: the server then stops the reading at its next sheet, so nothing more is spent on it.
   */
  readFollowing: (file: File, note: string | undefined, onThought: (text: string) => void, left?: AbortSignal) => spendingAi((async () => {
    const form = new FormData();
    form.append("file", file);
    if (note?.trim()) form.append("note", note.trim());
    const response = await fetch(`${BFF_PATH}/drawing-readings/streams`, { method: "POST", headers: { Accept: "text/event-stream", ...aiSubjectHeaders() }, body: form, credentials: "same-origin", ...(left ? { signal: left } : {}) });
    if (!response.ok || !response.body) {
      const refused = (await response.json().catch(() => null)) as { error?: { message?: string }; message?: string } | null;
      throw new Error(refused?.error?.message ?? refused?.message ?? READ_REFUSALS[response.status] ?? "The drawing could not be read.");
    }
    const reader = response.body.getReader(), decoder = new TextDecoder("utf-8");
    let buffer = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const read = sseFrames(buffer + decoder.decode(value, { stream: true }));
      buffer = read.rest;
      for (const raw of read.events) {
        const event = raw as { type?: string; text?: string; result?: DrawingReadingResult; message?: string };
        if (event.type === "thinking" && typeof event.text === "string") onThought(event.text);
        else if (event.type === "reading" && event.result) return event.result;
        else if (event.type === "error") throw new Error(event.message ?? "The drawing could not be read.");
      }
    }
    throw new Error("The reading stopped before it was finished. Send the drawing again.");
  })()),
  /** POST /intake-answers: one question, about what is attached: drawings, pictures, STEP files or a zip of them. Spends the caller's AI budget. */
  ask: (question: string, files: readonly File[] = [], picked: readonly { id: string; name: string }[] = []) => {
    const form = new FormData();
    form.append("question", question);
    for (const file of files) form.append("file", file);
    // BOMs and parts of the person's own work to compare with: the answer reads them as the person (read_your_work).
    if (picked.length > 0) form.append("picked", JSON.stringify(picked));
    return spendingAi(apiClient.uploadFiles<IntakeAnswer>("/intake-answers", form, { timeout: 400_000, headers: aiSubjectHeaders() }));   // a zip is unpacked and its STEP files measured before the model answers
  },
  /**
   * POST /intake-process-options: for each part sent, up to four processes that could make it, the recommended one first, from the
   * drawings and 3D models (`files`), what the person wrote and what was read of the parts. Spends the caller's AI budget.
   */
  processOptions: (note: string, known: string, files: readonly File[], readings: readonly PartReadingForReview[] = []) => {
    const form = new FormData();
    if (note.trim()) form.append("note", note.trim());
    if (known.trim()) form.append("known", known.trim());
    if (readings.length > 0) form.append("readings", JSON.stringify(readings));
    for (const file of files) form.append("file", file);
    return spendingAi(apiClient.uploadFiles<IntakeProcessOptions>("/intake-process-options", form, { timeout: 400_000, headers: aiSubjectHeaders() }));   // the 3D model is measured, and the web may be searched, before the model answers
  },
  /**
   * POST /intake-picks: up to three likely materials, or the answer the person's words mean (a few when they could mean several); none
   * is a valid answer. Spends the caller's AI budget. `ruledOut`: why nothing was picked, when the material the part is stated to be made
   * of rules it out by Master Data (a plastic part and a metal casting process): no model was asked then.
   */
  pick: (body: IntakePickRequest) =>
    spendingAi(apiClient.post<{ picks: IntakePick[]; model: string; ruledOut?: string }>("/intake-picks", body, { timeout: 75_000, retry: false, headers: aiSubjectHeaders() })),
  /** POST /intake-briefs: what the person's words state that a cost needs (quantity, life, place, how it is made). Spends the caller's AI budget. */
  brief: (body: { said: string; places: string[] }) =>
    spendingAi(apiClient.post<{ brief: IntakeBrief; model: string }>("/intake-briefs", body, { timeout: 40_000, retry: false, headers: aiSubjectHeaders() })),
  /** POST /intake-titles: two words that name a chat, from what was sent and what the drawing shows. Spends the caller's AI budget. */
  title: (body: { said: string; about: string }) =>
    spendingAi(apiClient.post<{ title: string; model: string }>("/intake-titles", body, { timeout: 40_000, retry: false, headers: aiSubjectHeaders() })),
};
