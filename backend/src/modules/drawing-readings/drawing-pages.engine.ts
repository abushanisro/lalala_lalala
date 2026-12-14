/**
 * What the cad-engine says of a drawing file's pages, for the readers of this module: what each page is (POST /drawing/document) and
 * one page as pictures the vision model takes whole (POST /drawing/pictures). Both answer null when the engine could not say: an
 * engine fault is never the reason a drawing is not read, the caller then reads the file as a whole.
 */
import { Logger } from '@nestjs/common';

import { documentOf, type DrawingDocument } from './drawing-document';
import { drawingFileKind } from './drawing-reading';
import { SHEET_PICTURE_LIMITS, sheetPicturesOf, type SheetPictures } from './drawing-sheet-reading';
import { DEFAULT_CAD_ENGINE_URL } from '../../common/engine-urls';
import { cadEngineHttp } from '../../common/resilience/engine-http';

/** A page is read and rendered in well under a second; the wait is the engine being busy with a model. */
const PAGES_TIMEOUT_MS = 60_000;
const logger = new Logger('DrawingPages');

async function ask(path: string, body: Record<string, unknown>): Promise<unknown> {
  const key = process.env.CAD_ENGINE_API_KEY || '';
  const response = await cadEngineHttp.post<unknown>(
    `${process.env.CAD_ENGINE_URL || DEFAULT_CAD_ENGINE_URL}${path}`, body,
    { headers: { 'Content-Type': 'application/json', ...(key && { 'X-API-Key': key }) }, timeout: PAGES_TIMEOUT_MS, maxContentLength: 150 * 1024 * 1024 },
  );
  return response.data;
}

/** Every page of the drawing classed, or null: the file is no PDF, or the engine could not say. */
export async function classedPages(pdf: Buffer): Promise<DrawingDocument | null> {
  if (drawingFileKind(pdf) !== 'pdf') return null;
  try {
    return documentOf(await ask('/drawing/document', { pdfBase64: pdf.toString('base64') }));
  } catch (failure) {
    logger.warn(`The drawing's pages could not be classed: ${failure instanceof Error ? failure.message : String(failure)}`);
    return null;
  }
}

/** One page (1 is the first) as its overview and tiles inside the vision model's picture limits, or null. */
export async function sheetPictures(pdf: Buffer, page: number): Promise<SheetPictures | null> {
  try {
    const pictures = sheetPicturesOf(await ask('/drawing/pictures', { pdfBase64: pdf.toString('base64'), page, ...SHEET_PICTURE_LIMITS }), page);
    if (!pictures) logger.warn(`Sheet ${page}: the engine's pictures are not ones that can be sent.`);
    return pictures;
  } catch (failure) {
    logger.warn(`Sheet ${page} could not be made into pictures: ${failure instanceof Error ? failure.message : String(failure)}`);
    return null;
  }
}
