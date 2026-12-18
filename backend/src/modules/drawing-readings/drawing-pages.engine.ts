import { Logger } from '@nestjs/common';

import { documentOf, type DrawingDocument } from './drawing-document';
import { drawingFileKind } from './drawing-reading';
import {
  SHEET_PICTURE_LIMITS,
  sheetPicturesOf,
  type SheetPictures,
} from './drawing-sheet-reading';
import { DEFAULT_CAD_ENGINE_URL } from '../../common/engine-urls';
import { cadEngineHttp } from '../../common/resilience/engine-http';

const PAGES_TIMEOUT_MS = 60_000;
const logger = new Logger('DrawingPages');

async function ask(path: string, body: Record<string, unknown>): Promise<unknown> {
  const key = process.env.CAD_ENGINE_API_KEY || '';
  const response = await cadEngineHttp.post<unknown>(
    `${process.env.CAD_ENGINE_URL || DEFAULT_CAD_ENGINE_URL}${path}`,
    body,
    {
      headers: { 'Content-Type': 'application/json', ...(key && { 'X-API-Key': key }) },
      timeout: PAGES_TIMEOUT_MS,
      maxContentLength: 150 * 1024 * 1024,
    },
  );
  return response.data;
}

export async function classedPages(pdf: Buffer): Promise<DrawingDocument | null> {
  if (drawingFileKind(pdf) !== 'pdf') return null;
  try {
    return documentOf(
      await ask('/drawing/document', { pdfBase64: pdf.toString('base64') }),
    );
  } catch (failure) {
    logger.warn(
      `The drawing's pages could not be classed: ${failure instanceof Error ? failure.message : String(failure)}`,
    );
    return null;
  }
}

export async function sheetPictures(
  pdf: Buffer,
  page: number,
): Promise<SheetPictures | null> {
  try {
    const pictures = sheetPicturesOf(
      await ask('/drawing/pictures', {
        pdfBase64: pdf.toString('base64'),
        page,
        ...SHEET_PICTURE_LIMITS,
      }),
      page,
    );
    if (!pictures)
      logger.warn(`Sheet ${page}: the engine's pictures are not ones that can be sent.`);
    return pictures;
  } catch (failure) {
    logger.warn(
      `Sheet ${page} could not be made into pictures: ${failure instanceof Error ? failure.message : String(failure)}`,
    );
    return null;
  }
}
