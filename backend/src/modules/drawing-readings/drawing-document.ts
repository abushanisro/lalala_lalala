/**
 * A PDF drawing as one document: every page classed by the cad-engine (POST /drawing/document, drawing3d/document.py, `doc_v1`), with
 * the counts each class was decided from.
 *
 *   vector     drawn lines and text: the sheet reader can read it      mixed      drawn lines and pictures that cover part of the page
 *   bitmap     no drawn lines: the drawing is a picture                outlined   drawn lines but no text (text turned into outlines)
 *   text_only  text only: a page of notes                              blank      nothing
 *
 * A solid is built from one sheet (READ_PAGE). Every other sheet that is not blank is a sheet nothing was checked against: it may hold
 * a view with more features, a section, or the note that states the unit. A solid of such a drawing is never `verified` by itself
 * (drawing-model.ts builtStatus); an engineer who has the whole drawing approves it.
 *
 * Pure: no engine call, no database. The engine's answer is checked here before it is kept; an answer that is not in this form is no
 * record at all.
 */

export const DRAWING_DOCUMENT_VERSION = 'doc_v1';

export const DRAWING_PAGE_CLASSES = ['vector', 'mixed', 'bitmap', 'outlined', 'text_only', 'blank'] as const;
export type DrawingPageClass = (typeof DRAWING_PAGE_CLASSES)[number];

/** The page a solid is built from today. */
export const READ_PAGE = 1;

export interface DrawingPagePicture {
  box: [number, number, number, number];
  /** The share of the page it covers. */
  share: number;
  widthPx: number;
  heightPx: number;
  /** Its pixels along one millimetre of paper. */
  pxPerMm: number | null;
}

export interface DrawingDocumentPage {
  /** 1 for the first page. */
  page: number;
  class: DrawingPageClass;
  /** The sheet reader can be given this page. */
  readable: boolean;
  widthMm: number;
  heightMm: number;
  /** "SHEET n OF N" as the page prints it. */
  sheet: { n: number; of: number } | null;
  /** The counts the class was decided from; pxPerMm is the coarsest picture that counts. */
  why: { strokes: number; chords: number; textLines: number; pictures: number; pictureShare: number; pxPerMm: number | null };
  pictures: DrawingPagePicture[];
}

export interface DrawingDocument {
  version: string;
  /** SHA-256 of the file's bytes: the document's key. */
  sha256: string;
  pageCount: number;
  /** Pages classed (a file longer than any drawing set is classed up to a limit). */
  classed: number;
  pages: DrawingDocumentPage[];
}

const count = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0;
const amount = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const density = (value: unknown): number | null => (amount(value) && value > 0 ? value : null);

function pictureOf(raw: unknown): DrawingPagePicture | null {
  const p = raw as Partial<DrawingPagePicture> | null;
  if (!p || !Array.isArray(p.box) || p.box.length !== 4 || !p.box.every(v => typeof v === 'number' && Number.isFinite(v))) return null;
  if (!amount(p.share) || !count(p.widthPx) || !count(p.heightPx)) return null;
  return { box: [p.box[0], p.box[1], p.box[2], p.box[3]], share: p.share, widthPx: p.widthPx, heightPx: p.heightPx, pxPerMm: density(p.pxPerMm) };
}

function pageOf(raw: unknown): DrawingDocumentPage | null {
  const p = raw as (Partial<Omit<DrawingDocumentPage, 'pictures'>> & { pictures?: unknown }) | null;
  if (!p || !count(p.page) || p.page < 1 || !DRAWING_PAGE_CLASSES.includes(p.class as DrawingPageClass)) return null;
  const why = p.why;
  if (!why || !count(why.strokes) || !count(why.chords) || !count(why.textLines) || !count(why.pictures) || !amount(why.pictureShare)) return null;
  if (!amount(p.widthMm) || !amount(p.heightMm)) return null;
  const sheet = p.sheet && count(p.sheet.n) && count(p.sheet.of) && p.sheet.n >= 1 && p.sheet.n <= p.sheet.of ? { n: p.sheet.n, of: p.sheet.of } : null;
  const read = Array.isArray(p.pictures) ? p.pictures.map(pictureOf) : [];
  const pictures = read.filter((picture): picture is DrawingPagePicture => picture !== null);
  if (pictures.length !== read.length) return null;
  return {
    page: p.page, class: p.class as DrawingPageClass, readable: p.readable === true, widthMm: p.widthMm, heightMm: p.heightMm, sheet,
    why: { strokes: why.strokes, chords: why.chords, textLines: why.textLines, pictures: why.pictures, pictureShare: why.pictureShare, pxPerMm: density(why.pxPerMm) },
    pictures,
  };
}

/** The engine's answer as a document record, or null when it is not one: a page missing, out of order or of no known class. */
export function documentOf(raw: unknown): DrawingDocument | null {
  const d = raw as Partial<DrawingDocument> | null;
  if (!d || typeof d.version !== 'string' || typeof d.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(d.sha256)) return null;
  if (!count(d.pageCount) || !count(d.classed) || !Array.isArray(d.pages) || d.pages.length !== d.classed || d.classed > d.pageCount) return null;
  const pages = d.pages.map(pageOf).filter((page): page is DrawingDocumentPage => page !== null);
  if (pages.length !== d.classed || pages.some((page, index) => page.page !== index + 1)) return null;
  return { version: d.version, sha256: d.sha256, pageCount: d.pageCount, classed: d.classed, pages };
}

/**
 * The sheets of the file a solid was not checked against: every page but the one read, unless the document says it is blank. Without a
 * document record (an older engine, or one that could not class the file) every other page counts: what is not known is not blank.
 */
export function unreadSheets(document: DrawingDocument | null | undefined, pageCount: number, read: number = READ_PAGE): number[] {
  const total = Math.max(document?.pageCount ?? 0, Number.isInteger(pageCount) ? pageCount : 0);
  const blank = new Set((document?.pages ?? []).filter(page => page.class === 'blank').map(page => page.page));
  const out: number[] = [];
  for (let page = 1; page <= total; page += 1) if (page !== read && !blank.has(page)) out.push(page);
  return out;
}

const listed = (pages: number[]): string => {
  const shown = pages.slice(0, 8).map(String);
  if (pages.length > shown.length) return `${shown.join(', ')} and ${pages.length - shown.length} more`;
  return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}` : shown.join('');
};

/** Why a solid of a drawing with sheets that were not read needs an engineer. */
export function unreadReason(unread: number[], read: number = READ_PAGE): string {
  return `Only sheet ${read} of the drawing was read: ${unread.length === 1 ? `sheet ${listed(unread)} is` : `sheets ${listed(unread)} are`} not checked against this solid.`;
}

/** What the pages show of the document: each sheet's class, and the pixels per millimetre of paper of a sheet that is a picture. */
export interface DrawingDocumentView {
  pageCount: number;
  /** The sheet the solid is built from. */
  read: number;
  pages: { page: number; class: DrawingPageClass; readable: boolean; pxPerMm: number | null; sheet: { n: number; of: number } | null }[];
}

export function documentView(raw: unknown): DrawingDocumentView | null {
  const document = documentOf(raw);
  if (!document) return null;
  return {
    pageCount: document.pageCount, read: READ_PAGE,
    pages: document.pages.map(page => ({ page: page.page, class: page.class, readable: page.readable, pxPerMm: page.why.pxPerMm, sheet: page.sheet })),
  };
}
