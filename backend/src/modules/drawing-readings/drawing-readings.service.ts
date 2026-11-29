import { BadGatewayException, Injectable, PayloadTooLargeException, UnsupportedMediaTypeException } from '@nestjs/common';

import {
  DRAWING_FILES, DRAWING_READING_SCHEMA, DRAWING_READING_SYSTEM, DrawingReadingError, drawingFileKind, readingFromAi, type DrawingReading,
} from './drawing-reading';
import { PART_SKETCH_SCHEMA, PART_SKETCH_SYSTEM, sketchFrom, type PartSketch } from './part-sketch';
import { AiBudgetService, type AiCaller, type AiSession } from '../../common/ai/ai-budget.service';

import type Anthropic from '@anthropic-ai/sdk';


/** Reading dimensions off a drawing is the step a wrong answer costs most, so it runs on the strongest reader. */
export const DRAWING_READING_MODEL = 'claude-opus-5-5';

export interface DrawingReadingResult { fileName: string; model: string; reading: DrawingReading }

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
    const drawing = drawingBlock(file.buffer);
    const said = note?.trim().slice(0, 500);

    const session = await this.ai.open(caller, 'drawing_extraction');
    // How the part is put together is asked beside the reading, so the person waits for the longer of the two and not for both.
    const stop = new AbortController();
    const sketching = this.sketched(session, drawing, said, stop.signal);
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
      // A file that is not a drawing has no part to put together, whatever was sketched from it.
      return { fileName: file.originalname, model: DRAWING_READING_MODEL, reading: reading.isDrawing ? { ...reading, sketch: await sketching } : reading };
    } finally {
      stop.abort();            // the reading failed: the sketch is not waited for
      await sketching;
      session.close();
    }
  }

  /**
   * How the part is put together, as the file shows it (part-sketch.ts): bodies and cuts in proportion, from a call of its own with
   * a small answer form. It is a help to the model that is built: when it cannot be had (the call fails, is stopped, or its answer
   * is not a sketch) there is none, and the part is built in its plain form as before. It never fails the reading.
   */
  private async sketched(session: AiSession, drawing: Anthropic.ImageBlockParam | Anthropic.DocumentBlockParam, said: string | undefined, signal: AbortSignal): Promise<PartSketch | null> {
    try {
      const message = await session.create({
        model: DRAWING_READING_MODEL,
        system: PART_SKETCH_SYSTEM,
        output_config: { effort: 'high', format: { type: 'json_schema', schema: PART_SKETCH_SCHEMA } },
        messages: [{ role: 'user', content: [drawing, { type: 'text', text: said ? `Redraw this part.\nThe person who uploaded it wrote: "${said}"` : 'Redraw this part.' }] }],
      }, { timeout: 150_000, maxRetries: 0, signal });
      if (message.stop_reason !== 'end_turn') return null;
      return sketchFrom(JSON.parse(message.content.flatMap(block => (block.type === 'text' ? [block.text] : [])).join('')));
    } catch {
      return null;
    }
  }
}
