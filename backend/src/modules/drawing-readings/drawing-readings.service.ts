import { BadGatewayException, ForbiddenException, Injectable, PayloadTooLargeException, UnsupportedMediaTypeException } from '@nestjs/common';

import {
  DRAWING_FILES, DRAWING_MACHINING_SCHEMA, DRAWING_MACHINING_SYSTEM, DRAWING_READING_SCHEMA, DRAWING_READING_SYSTEM, DrawingReadingError, drawingFileKind,
  machiningFromAi, readingFromAi, type DrawingFeature, type DrawingHole, type DrawingQuestion, type DrawingReading, type DrawingShape,
} from './drawing-reading';
import { AI_FILES_NOT_SENT, AiBudgetService, type AiCaller } from '../../common/ai/ai-budget.service';

import type Anthropic from '@anthropic-ai/sdk';


/** Reading dimensions off a drawing is the step a wrong answer costs most, so it runs on the strongest reader. */
export const DRAWING_READING_MODEL = 'claude-opus-5-5';

export interface DrawingReadingResult { fileName: string; model: string; reading: DrawingReading }

export interface DrawingMachiningResult { features: DrawingFeature[]; questions: DrawingQuestion[]; dropped: number }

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
  constructor(private readonly ai: AiBudgetService) {}

  async read(file: { buffer: Buffer; originalname: string }, caller: AiCaller, note?: string): Promise<DrawingReadingResult> {
    // Reading a drawing is sending it. Where files stay on this server it is refused before anything is opened, with what to do instead.
    if (!this.ai.filesMaySend()) {
      throw new ForbiddenException({ code: 'AI_FILES_NOT_AUTHORIZED', message: `${AI_FILES_NOT_SENT} Enter the part's sizes and tolerances by hand, or upload its 3D model: a STEP file is measured here.` });
    }
    const drawing = drawingBlock(file.buffer);
    const said = note?.trim().slice(0, 500);

    const session = await this.ai.open(caller, 'drawing_extraction');
    try {
      const message = await session.create({
        model: DRAWING_READING_MODEL,
        system: DRAWING_READING_SYSTEM,
        output_config: { effort: 'high', format: { type: 'json_schema', schema: DRAWING_READING_SCHEMA } },
        messages: [{ role: 'user', content: [drawing, { type: 'text', text: said ? `Read this drawing.\nThe person who uploaded it wrote: "${said}"` : 'Read this drawing.' }] }],
      }, { timeout: 180_000, maxRetries: 1 });   // a dense drawing at high effort takes longer than the gateway's one minute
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
      return { fileName: file.originalname, model: DRAWING_READING_MODEL, reading };
    } finally {
      session.close();
    }
  }

  /**
   * The machining reading of a part that has no 3D model (DRAWING_MACHINING_SYSTEM): its machined features beyond the form and holes the
   * first reading gave, and what the drawing leaves open, as questions with options. A second call: both answers in one form are larger
   * than the model's API takes. Paid from the caller's budget; nothing is saved here.
   */
  async readMachining(file: { buffer: Buffer }, caller: AiCaller, read: { shape: DrawingShape | null; holes: DrawingHole[] }): Promise<DrawingMachiningResult> {
    if (!this.ai.filesMaySend()) {
      throw new ForbiddenException({ code: 'AI_FILES_NOT_AUTHORIZED', message: `${AI_FILES_NOT_SENT} Enter the part's sizes by hand, or upload its 3D model: a STEP file is measured here.` });
    }
    const drawing = drawingBlock(file.buffer);
    const given = `The part's overall form and holes, as already read (millimetres): ${JSON.stringify({ shape: read.shape, holes: read.holes })}`;
    const session = await this.ai.open(caller, 'drawing_extraction');
    try {
      const message = await session.create({
        model: DRAWING_READING_MODEL,
        system: DRAWING_MACHINING_SYSTEM,
        output_config: { effort: 'high', format: { type: 'json_schema', schema: DRAWING_MACHINING_SCHEMA } },
        messages: [{ role: 'user', content: [drawing, { type: 'text', text: `${given}\nRead the machined features of this drawing.` }] }],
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
}
