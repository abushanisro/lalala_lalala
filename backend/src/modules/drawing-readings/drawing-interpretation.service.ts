import { BadGatewayException, ForbiddenException, Injectable, Logger } from '@nestjs/common';

import { documentOf, type DrawingDocument } from './drawing-document';
import {
  DRAWING_INTERPRETATION_SCHEMA, DRAWING_INTERPRETATION_SYSTEM, DrawingInterpretationError, interpretationFromAi, sheetDigest,
  type DrawingInterpretation, type DrawingSheet, type ReadSheet,
} from './drawing-interpretation';
import { drawingFileKind } from './drawing-reading';
import { DRAWING_READING_MODEL, drawingBlock } from './drawing-readings.service';
import { AI_FILES_NOT_SENT, AiBudgetService, type AiCaller } from '../../common/ai/ai-budget.service';
import { DEFAULT_CAD_ENGINE_URL } from '../../common/engine-urls';
import { cadEngineHttp } from '../../common/resilience/engine-http';

export type DrawingInterpretationResult =
  /** Nothing to build from: a picture, a scan, or a PDF whose sizes are outlines. Nothing was sent to the model. */
  | { status: 'not_vector'; reason: string; sheetVersion: string | null }
  | { status: 'interpreted'; model: string; sheet: { version: string; views: number; tokens: number; dimensions: number }; interpretation: DrawingInterpretation };

/** How long the engine may take to read one sheet: a dense sheet of many thousand strokes takes a few seconds. */
const SHEET_TIMEOUT_MS = 60_000;

/**
 * Stage 2 of a solid from a vector PDF drawing (drawing-interpretation.ts): the engine reads the sheet into numbered pieces, then the
 * model says what they are, by id only. Paid from the caller's AI budget; nothing is saved here.
 */
@Injectable()
export class DrawingInterpretationService {
  private readonly logger = new Logger(DrawingInterpretationService.name);

  constructor(private readonly ai: AiBudgetService) {}

  /** The sheet as the cad-engine reads it (POST /drawing/sheet). */
  async sheetOf(pdf: Buffer, page = 0): Promise<DrawingSheet> {
    const key = process.env.CAD_ENGINE_API_KEY || '';
    const response = await cadEngineHttp.post<DrawingSheet>(
      `${process.env.CAD_ENGINE_URL || DEFAULT_CAD_ENGINE_URL}/drawing/sheet`,
      { pdfBase64: pdf.toString('base64'), page },
      { headers: { 'Content-Type': 'application/json', ...(key && { 'X-API-Key': key }) }, timeout: SHEET_TIMEOUT_MS, maxContentLength: 150 * 1024 * 1024 },
    );
    return response.data;
  }

  /**
   * Every page of the drawing classed (POST /drawing/document), or null: the file is no PDF, or the engine could not say (an engine
   * from before the route answers 404). A build goes on without the record; what is not known of the other sheets is then not blank.
   */
  async documentOf(pdf: Buffer): Promise<DrawingDocument | null> {
    if (drawingFileKind(pdf) !== 'pdf') return null;
    const key = process.env.CAD_ENGINE_API_KEY || '';
    try {
      const response = await cadEngineHttp.post<unknown>(
        `${process.env.CAD_ENGINE_URL || DEFAULT_CAD_ENGINE_URL}/drawing/document`,
        { pdfBase64: pdf.toString('base64') },
        { headers: { 'Content-Type': 'application/json', ...(key && { 'X-API-Key': key }) }, timeout: SHEET_TIMEOUT_MS, maxContentLength: 150 * 1024 * 1024 },
      );
      return documentOf(response.data);
    } catch (failure) {
      this.logger.warn(`The drawing's pages could not be classed: ${failure instanceof Error ? failure.message : String(failure)}`);
      return null;
    }
  }

  async interpret(file: { buffer: Buffer }, caller: AiCaller): Promise<DrawingInterpretationResult> {
    return (await this.interpretSheet(file, caller)).result;
  }

  /** The interpretation and the sheet it names (the solid is built from both); `sheet` is null when the drawing is not a vector PDF. */
  async interpretSheet(file: { buffer: Buffer }, caller: AiCaller): Promise<{ result: DrawingInterpretationResult; sheet: ReadSheet | null }> {
    // A solid is never built from a picture of a drawing: only a vector PDF's own sizes can be pointed at.
    if (drawingFileKind(file.buffer) !== 'pdf') {
      return { result: { status: 'not_vector', reason: 'The drawing is a picture, not a PDF: a solid is built only from a vector PDF drawing.', sheetVersion: null }, sheet: null };
    }
    const sheet = await this.sheetOf(file.buffer);
    if (sheet.status !== 'ok') return { result: { status: 'not_vector', reason: sheet.reason, sheetVersion: sheet.version }, sheet: null };
    if (!this.ai.filesMaySend()) {
      throw new ForbiddenException({ code: 'AI_FILES_NOT_AUTHORIZED', message: `${AI_FILES_NOT_SENT} The drawing's sheet was read here; its views and features need the AI to be named.` });
    }

    const session = await this.ai.open(caller, 'drawing_extraction');
    try {
      const message = await session.create({
        model: DRAWING_READING_MODEL,
        system: DRAWING_INTERPRETATION_SYSTEM,
        output_config: { effort: 'high', format: { type: 'json_schema', schema: DRAWING_INTERPRETATION_SCHEMA } },
        messages: [{
          role: 'user',
          content: [drawingBlock(file.buffer), { type: 'text', text: `The sheet as read (page ${sheet.page.index + 1}):\n\n${sheetDigest(sheet)}\n\nInterpret this sheet by its ids.` }],
        }],
      }, { timeout: 180_000, maxRetries: 1 });
      if (message.stop_reason === 'refusal') throw new BadGatewayException('The AI service declined to interpret this drawing.');
      if (message.stop_reason === 'max_tokens') throw new BadGatewayException('This drawing holds more than one interpretation can take.');
      const answer = message.content.flatMap(block => (block.type === 'text' ? [block.text] : [])).join('');
      let interpretation: DrawingInterpretation;
      try {
        interpretation = interpretationFromAi(JSON.parse(answer), sheet);
      } catch (error) {
        if (error instanceof DrawingInterpretationError || error instanceof SyntaxError) throw new BadGatewayException('The AI service did not return an interpretation of this drawing.');
        throw error;
      }
      return {
        result: {
          status: 'interpreted', model: DRAWING_READING_MODEL,
          sheet: { version: sheet.version, views: sheet.views.length, tokens: sheet.tokens.length, dimensions: sheet.dimensions.length },
          interpretation,
        },
        sheet,
      };
    } finally {
      session.close();
    }
  }
}
