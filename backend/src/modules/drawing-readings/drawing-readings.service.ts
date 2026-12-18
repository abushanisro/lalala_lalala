import { BadGatewayException, ForbiddenException, HttpException, Injectable, Logger, PayloadTooLargeException, UnsupportedMediaTypeException } from '@nestjs/common';

import { DRAWING_DIMENSIONS_SCHEMA, DRAWING_DIMENSIONS_SYSTEM, dimensionsFromAi } from './drawing-dimension-count';
import { classedPages, sheetPictures } from './drawing-pages.engine';
import {
  DRAWING_FILES, DRAWING_MACHINING_SCHEMA, DRAWING_MACHINING_SYSTEM, DRAWING_READING_SCHEMA, DRAWING_READING_SYSTEM, DrawingReadingError, drawingFileKind,
  machiningFromAi, readingFromAi, type DrawingFeature, type DrawingHole, type DrawingQuestion, type DrawingReading, type DrawingShape,
} from './drawing-reading';
import { DRAWING_SHEET_SCHEMA, DRAWING_SHEET_SYSTEM, SHEETS_AT_ONCE, sheetContent, sheetFeaturesGiven, sheetFromAi, sheetsGiven, sheetsToRead, type SheetReading, holesWithSources, dimensionsOfSheets } from './drawing-sheet-reading';
import { DRAWING_SIZE_SCHEMA, DRAWING_SIZE_SYSTEM, sizesFromAi, type DrawingSizeEstimate } from './drawing-size';
import { AI_FILES_NOT_SENT, AiBudgetService, type AiCaller, type AiSession } from '../../common/ai/ai-budget.service';

import type Anthropic from '@anthropic-ai/sdk';


/** Reading dimensions off a drawing is the step a wrong answer costs most, so it runs on the strongest reader. */
export const DRAWING_READING_MODEL = 'claude-opus-5-5';

/**
 * `sheets`: each sheet's own reading, when the drawing was read sheet by sheet (drawing-sheet-reading.ts); absent when it was read as
 * a whole. `reading` is the one reading of the part either way.
 */
export interface DrawingReadingResult { fileName: string; model: string; reading: DrawingReading; sheets?: SheetReading[] }

/**
 * The person a reading was being made for has left (the page was closed, the chat started over): no further sheet is read for them.
 * A reading takes minutes and several calls; each one not made is the caller's allowance kept.
 */
export class ReaderLeftError extends Error {
  constructor() { super('The reader left before the drawing was read.'); }
}

export interface DrawingMachiningResult { features: DrawingFeature[]; questions: DrawingQuestion[]; dropped: number }

export interface DrawingSizesResult { sizes: DrawingSizeEstimate[]; model: string }

/**
 * A drawing file as the model takes it: an image, or a PDF as a document. The kind is told from the file's first bytes, never its
 * name; a file that is not a drawing (415) or is over the size the model's API takes of its kind (413) is refused.
 */
export function drawingBlock(buffer: Buffer): Anthropic.ImageBlockParam | Anthropic.DocumentBlockParam {
  const kind = drawingFileKind(buffer);
  if (!kind) {
    throw new UnsupportedMediaTypeException({ code: 'not_a_drawing_file', message: 'A drawing is a PNG, JPEG, WebP or GIF image, or a PDF.' });
  }
  const { mediaType, maxBytes } = DRAWING_FILES[kind];
  if (buffer.length > maxBytes) {
    throw new PayloadTooLargeException({ code: 'drawing_too_large', message: `This ${kind.toUpperCase()} is over the ${maxBytes / (1024 * 1024)} MB a drawing of that kind may be.` });
  }
  const data = buffer.toString('base64');
  return kind === 'pdf'
    ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data } }
    : { type: 'image', source: { type: 'base64', media_type: mediaType as Exclude<typeof mediaType, 'application/pdf'>, data } };
}

/**
 * Reads one drawing (an image or a PDF) with the vision model, through AiBudgetService like every other AI call: the caller's budget
 * pays for it. Nothing is saved: the answer goes back to the person, who checks it before anything is created from it.
 */
@Injectable()
export class DrawingReadingsService {
  private readonly logger = new Logger(DrawingReadingsService.name);

  constructor(private readonly ai: AiBudgetService) {}

  /**
   * `onThinking`: each piece of the model's summarized reasoning as it is written (what it looked at, what it made of it), for the
   * person to follow while the drawing is read. The reading itself is the same with or without it.
   */
  async read(file: { buffer: Buffer; originalname: string }, caller: AiCaller, note?: string, onThinking?: (delta: string) => void, left?: AbortSignal): Promise<DrawingReadingResult> {
    // Reading a drawing is sending it. Where files stay on this server it is refused before anything is opened, with what to do instead.
    if (!this.ai.filesMaySend()) {
      throw new ForbiddenException({ code: 'AI_FILES_NOT_AUTHORIZED', message: `${AI_FILES_NOT_SENT} Enter the part's sizes and tolerances by hand, or upload its 3D model: a STEP file is measured here.` });
    }
    const drawing = drawingBlock(file.buffer);
    const said = note?.trim().slice(0, 500);
    const ask = said ? `Read this drawing.\nThe person who uploaded it wrote: "${said}"` : 'Read this drawing.';
    // A drawing of several sheets, or one sheet too large to be sharp as a single picture, is read sheet by sheet first.
    const pages = sheetsToRead(await classedPages(file.buffer));

    // One session for the whole reading, however many calls it makes: one of the caller's running AI requests, not one a sheet.
    const session = await this.ai.open(caller, pages ? 'drawing_sheets' : 'drawing_extraction');
    try {
      const apart = pages ? await this.readSheets(session, file.buffer, pages, onThinking, left) : null;
      // The joining reading is the longest call of all: it is not made for a reader who has left.
      if (left?.aborted) throw new ReaderLeftError();
      // Streamed, so the reasoning reaches the person while the model reads; the model thinks either way (adaptive), this only shows it.
      const message = await session.stream({
        model: DRAWING_READING_MODEL,
        system: DRAWING_READING_SYSTEM,
        thinking: { type: 'adaptive', display: onThinking ? 'summarized' : 'omitted' },
        // Joining sheet readings is reconciling lists already read: at high effort it thought past the room ten sheets leave it.
        output_config: { effort: apart ? 'medium' : 'high', format: { type: 'json_schema', schema: DRAWING_READING_SCHEMA } },
        messages: [{ role: 'user', content: [drawing, { type: 'text', text: apart ? `${ask}\n\n${sheetsGiven(apart.sheets, apart.unread)}` : ask }] }],
      }, () => undefined, { timeout: apart ? 420_000 : 180_000, maxRetries: 1 }, onThinking);   // a dense drawing at high effort takes longer than the gateway's one minute
      if (message.stop_reason === 'refusal') throw new BadGatewayException('The AI service declined to read this file.');
      if (message.stop_reason === 'max_tokens') throw new BadGatewayException('This drawing holds more than one reading can take. Send it one sheet at a time.');
      const answer = message.content.flatMap(block => (block.type === 'text' ? [block.text] : [])).join('');
      let reading: DrawingReading;
      try {
        reading = readingFromAi(JSON.parse(answer));
      } catch (error) {
        if (error instanceof DrawingReadingError || error instanceof SyntaxError) throw new BadGatewayException('The AI service did not return a reading of this file.');
        throw error;
      }
      // Where each hole is called out, from the sheets' own readings: the joined reading's form has no room for it.
      if (apart) reading = { ...reading, holes: holesWithSources(reading.holes, apart.sheets) };
      // Its dimensions: the sheets' own counts added up, each made from sharp pictures; else counted in a reading of its own.
      if (reading.isDrawing) {
        reading = { ...reading, dimensionCount: (apart ? dimensionsOfSheets(apart.sheets, apart.unread) : null) ?? await this.countDimensions(session, drawing, left) };
      }
      return { fileName: file.originalname, model: DRAWING_READING_MODEL, reading, ...(apart ? { sheets: apart.sheets } : {}) };
    } finally {
      session.close();
    }
  }

  /**
   * The dimensions the drawing shows, counted view by view (drawing-dimension-count.ts). A count that fails does not fail the reading:
   * the drawing is then "not counted" (null), which its inspection says, and the reason is logged.
   */
  private async countDimensions(session: AiSession, drawing: ReturnType<typeof drawingBlock>, left?: AbortSignal): Promise<number | null> {
    if (left?.aborted) return null;
    try {
      const message = await session.stream({
        model: DRAWING_READING_MODEL,
        system: DRAWING_DIMENSIONS_SYSTEM,
        thinking: { type: 'adaptive', display: 'omitted' },
        output_config: { effort: 'medium', format: { type: 'json_schema', schema: DRAWING_DIMENSIONS_SCHEMA } },
        messages: [{ role: 'user', content: [drawing, { type: 'text', text: 'Count the dimensions on this drawing, view by view.' }] }],
      }, () => undefined, { timeout: 180_000, maxRetries: 1 });
      if (message.stop_reason === 'refusal' || message.stop_reason === 'max_tokens') throw new Error(`the count stopped: ${message.stop_reason}`);
      return dimensionsFromAi(JSON.parse(message.content.flatMap(block => (block.type === 'text' ? [block.text] : [])).join('')));
    } catch (error) {
      this.logger.warn(`The drawing's dimensions were not counted: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  }

  /**
   * Each sheet read on its own from the engine's pictures of it, SHEETS_AT_ONCE at a time. A sheet whose pictures or reading failed is
   * named in `unread`, and the joining reading is told so; when no sheet could be read apart the answer is null and the drawing is
   * read as a whole, as before. A refusal that is the caller's own (no budget left, AI switched off) ends the reading: it is not a
   * sheet's fault and the next sheet would meet it too. Once the reader has left (`left`), no further group of sheets is begun: the
   * calls in hand finish and are counted, the rest are not made.
   */
  private async readSheets(session: AiSession, pdf: Buffer, pages: number[], say?: (delta: string) => void, left?: AbortSignal): Promise<{ sheets: SheetReading[]; unread: number[] } | null> {
    const sheets: SheetReading[] = [], unread: number[] = [];
    for (let at = 0; at < pages.length; at += SHEETS_AT_ONCE) {
      if (left?.aborted) throw new ReaderLeftError();
      const group = pages.slice(at, at + SHEETS_AT_ONCE);
      say?.(`Reading sheet${group.length === 1 ? '' : 's'} ${group.join(', ')} of ${pages.length} at full sharpness.\n`);
      const read = await Promise.all(group.map(page => this.readSheet(session, pdf, page, pages.length).catch((failure: unknown) => {
        if (failure instanceof HttpException && [403, 429, 503].includes(failure.getStatus())) throw failure;
        this.logger.warn(`Sheet ${page} could not be read apart: ${failure instanceof Error ? failure.message : String(failure)}`);
        return 'unread' as const;
      })));
      group.forEach((page, i) => {
        const sheet = read[i];
        if (sheet === 'unread') unread.push(page);
        else if (sheet) sheets.push(sheet);
      });
    }
    if (sheets.length === 0) return null;
    say?.(`Joining the ${sheets.length} sheet readings into one reading of the part.\n`);
    return { sheets, unread };
  }

  /** One sheet's reading, or null when its pictures are no drawing. Throws when the pictures could not be made or the answer is no reading. */
  private async readSheet(session: AiSession, pdf: Buffer, page: number, of: number): Promise<SheetReading | null> {
    const pictures = await sheetPictures(pdf, page);
    if (!pictures) throw new Error('no pictures of the sheet');
    const message = await session.stream({
      model: DRAWING_READING_MODEL,
      system: DRAWING_SHEET_SYSTEM,
      thinking: { type: 'adaptive', display: 'omitted' },
      output_config: { effort: 'high', format: { type: 'json_schema', schema: DRAWING_SHEET_SCHEMA } },
      messages: [{ role: 'user', content: sheetContent(pictures, of) }],
    }, () => undefined, { timeout: 300_000, maxRetries: 1 });
    if (message.stop_reason === 'refusal' || message.stop_reason === 'max_tokens') throw new Error(`the reading stopped: ${message.stop_reason}`);
    const answer = message.content.flatMap(block => (block.type === 'text' ? [block.text] : [])).join('');
    return sheetFromAi(JSON.parse(answer), page);
  }

  /**
   * The machining reading of a part that has no 3D model (DRAWING_MACHINING_SYSTEM): its machined features beyond the form and holes the
   * first reading gave, and what the drawing leaves open, as questions with options. A second call: both answers in one form are larger
   * than the model's API takes. Paid from the caller's budget; nothing is saved here.
   */
  async readMachining(file: { buffer: Buffer }, caller: AiCaller, read: { shape: DrawingShape | null; holes: DrawingHole[] }, sheets: readonly SheetReading[] = []): Promise<DrawingMachiningResult> {
    if (!this.ai.filesMaySend()) {
      throw new ForbiddenException({ code: 'AI_FILES_NOT_AUTHORIZED', message: `${AI_FILES_NOT_SENT} Enter the part's sizes by hand, or upload its 3D model: a STEP file is measured here.` });
    }
    const drawing = drawingBlock(file.buffer);
    const given = `The part's overall form and holes, as already read (millimetres): ${JSON.stringify({ shape: read.shape, holes: read.holes })}`;
    // The features each sheet's own reading found, when the drawing was read sheet by sheet: sharper than the pages of the file.
    const found = sheetFeaturesGiven(sheets);
    const session = await this.ai.open(caller, 'drawing_extraction');
    try {
      const message = await session.create({
        model: DRAWING_READING_MODEL,
        system: DRAWING_MACHINING_SYSTEM,
        output_config: { effort: 'high', format: { type: 'json_schema', schema: DRAWING_MACHINING_SCHEMA } },
        messages: [{ role: 'user', content: [drawing, { type: 'text', text: `${given}\n${found ? `${found}\n` : ''}Read the machined features of this drawing.` }] }],
      }, { timeout: 180_000, maxRetries: 1 });
      if (message.stop_reason === 'refusal') throw new BadGatewayException('The AI service declined to read this file.');
      if (message.stop_reason === 'max_tokens') throw new BadGatewayException('This drawing holds more than one reading can take. Send it one sheet at a time.');
      const answer = message.content.flatMap(block => (block.type === 'text' ? [block.text] : [])).join('');
      try {
        return machiningFromAi(JSON.parse(answer));
      } catch (error) {
        if (error instanceof DrawingReadingError || error instanceof SyntaxError) throw new BadGatewayException('The AI service did not return a machining reading of this file.');
        throw error;
      }
    } finally {
      session.close();
    }
  }

  /**
   * The overall size a part most likely has, worked out from a drawing that does not dimension it (DRAWING_SIZE_SYSTEM): what the
   * question about its size offers. Paid from the caller's budget; nothing is saved here. No estimate is a valid answer.
   */
  async estimateSizes(file: { buffer: Buffer }, caller: AiCaller, note?: string): Promise<DrawingSizesResult> {
    if (!this.ai.filesMaySend()) {
      throw new ForbiddenException({ code: 'AI_FILES_NOT_AUTHORIZED', message: `${AI_FILES_NOT_SENT} Type the part's overall size, or upload its 3D model: a STEP file is measured here.` });
    }
    const drawing = drawingBlock(file.buffer);
    const said = note?.trim().slice(0, 500);
    const session = await this.ai.open(caller, 'drawing_extraction');
    try {
      const message = await session.create({
        model: DRAWING_READING_MODEL,
        system: DRAWING_SIZE_SYSTEM,
        output_config: { effort: 'high', format: { type: 'json_schema', schema: DRAWING_SIZE_SCHEMA } },
        messages: [{ role: 'user', content: [drawing, { type: 'text', text: said ? `Work out the overall size of the part on this drawing.\nThe person who uploaded it wrote: "${said}"` : 'Work out the overall size of the part on this drawing.' }] }],
      }, { timeout: 180_000, maxRetries: 1 });
      if (message.stop_reason === 'refusal') throw new BadGatewayException('The AI service declined to read this file.');
      if (message.stop_reason === 'max_tokens') throw new BadGatewayException('This drawing holds more than one reading can take. Send it one sheet at a time.');
      const answer = message.content.flatMap(block => (block.type === 'text' ? [block.text] : [])).join('');
      try {
        return { sizes: sizesFromAi(JSON.parse(answer)), model: DRAWING_READING_MODEL };
      } catch (error) {
        if (error instanceof SyntaxError) throw new BadGatewayException('The AI service did not return a size for this file.');
        throw error;
      }
    } finally {
      session.close();
    }
  }
}
