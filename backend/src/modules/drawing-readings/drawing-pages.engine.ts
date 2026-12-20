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

import type { DxfFlatRead, FlatPatternsFound } from './drawing-sheet-metal';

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

const isFound = (v: unknown): v is FlatPatternsFound =>
  typeof v === 'object' &&
  v !== null &&
  Array.isArray((v as { candidates?: unknown }).candidates) &&
  'flat' in v;

export async function flatPatternsOf(pdf: Buffer): Promise<FlatPatternsFound | null> {
  if (drawingFileKind(pdf) !== 'pdf') return null;
  try {
    const found = await ask('/drawing/flat-pattern', {
      pdfBase64: pdf.toString('base64'),
    });
    return isFound(found) ? found : null;
  } catch (failure) {
    logger.warn(
      `The drawing's flat pattern could not be read: ${failure instanceof Error ? failure.message : String(failure)}`,
    );
    return null;
  }
}

const isDxfFlat = (v: unknown): v is DxfFlatRead =>
  typeof v === 'object' &&
  v !== null &&
  typeof (v as { ok?: unknown }).ok === 'boolean' &&
  typeof (v as { units?: { stated?: unknown } }).units?.stated === 'boolean' &&
  Array.isArray((v as { holes?: unknown }).holes) &&
  Array.isArray((v as { bendLinesMm?: unknown }).bendLinesMm) &&
  Array.isArray((v as { unread?: unknown }).unread);

export async function dxfFlatOf(dxf: Buffer): Promise<DxfFlatRead | null> {
  try {
    const read = await ask('/drawing/dxf-flat', { dxfBase64: dxf.toString('base64') });
    return isDxfFlat(read) ? read : null;
  } catch (failure) {
    logger.warn(
      `The part's DXF could not be read: ${failure instanceof Error ? failure.message : String(failure)}`,
    );
    return null;
  }
}
