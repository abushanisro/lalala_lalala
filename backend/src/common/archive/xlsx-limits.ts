import { RESOURCE_LIMITS, type XlsxLimits } from '../resource-limits';
import type { ZipLimits } from './inspect-zip';

/** The multipart limit for a spreadsheet upload (compressed bytes), enforced by multer while it reads the request. */
export const MAX_XLSX_UPLOAD_BYTES = 20 * 1024 * 1024;

/** The shared archive gate's limits for a workbook (configured in common/resource-limits.ts). */
export function xlsxZipLimits(limits: XlsxLimits = RESOURCE_LIMITS.xlsx): ZipLimits {
  return {
    maxEntries: limits.maxEntries,
    maxEntryBytes: limits.maxEntryBytes,
    maxTotalBytes: limits.maxExpandedBytes,
    maxRatio: limits.maxRatio,
    prefixLimits: [{ prefix: 'xl/media/', maxBytes: limits.maxMediaEntryBytes }],
  };
}

