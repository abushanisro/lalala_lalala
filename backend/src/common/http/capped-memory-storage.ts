import { PayloadTooLargeException } from '@nestjs/common';

import { RESOURCE_LIMITS } from '../resource-limits';

import type { Request } from 'express';
import type { StorageEngine } from 'multer';

// multer's `limits.fileSize` bounds one file, and `files` how many, but nothing bounds their sum: 25 files of MAX_UPLOAD_MB each are
// 25 x MAX_UPLOAD_MB held in the heap at once. This is multer's in-memory storage with one more rule: all the files of one request
// together may not pass `maxTotalBytes` (MULTIPART_MAX_TOTAL_MB), answered with 413 and the request's remaining parts dropped. Use it
// on the endpoints that take several files; a single-file endpoint is already bounded by its fileSize.

/** Room for the form fields and part headers that a Content-Length counts besides the files. */
const ENVELOPE_SLACK_BYTES = 1024 * 1024;

const tooLarge = (maxTotalBytes: number) =>
  new PayloadTooLargeException(`The files together are larger than the ${Math.floor(maxTotalBytes / (1024 * 1024))} MB one request may carry. Send fewer files at a time, or put them in a .zip.`);

/** multer's memoryStorage, refusing a request whose files together pass maxTotalBytes. */
export function cappedMemoryStorage(maxTotalBytes: number = RESOURCE_LIMITS.multipartTotalBytes): StorageEngine {
  const received = new WeakMap<object, number>();
  return {
    _handleFile(req: Request, file, callback) {
      // A declared size over the cap is refused before a byte of it is read.
      const declared = Number(req.headers['content-length']);
      if (Number.isFinite(declared) && declared > maxTotalBytes + ENVELOPE_SLACK_BYTES) {
        callback(tooLarge(maxTotalBytes));
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      let finished = false;
      const finish = (error: Error | null) => {
        if (finished) return;
        finished = true;
        if (error) {
          chunks.length = 0;
          file.stream.resume(); // let multer drain the rest of this part instead of stalling the connection
          callback(error);
        } else {
          const buffer = Buffer.concat(chunks, size);
          callback(null, { buffer, size });
        }
      };
      file.stream.on('data', (chunk: Buffer) => {
        if (finished) return;
        size += chunk.length;
        const total = (received.get(req) ?? 0) + chunk.length;
        received.set(req, total);
        if (total > maxTotalBytes) finish(tooLarge(maxTotalBytes));
        else chunks.push(chunk);
      });
      file.stream.once('end', () => { finish(null); });
      file.stream.once('error', (error: Error) => { finish(error); });
    },
    _removeFile(_req, file, callback) {
      delete (file as { buffer?: Buffer }).buffer;
      callback(null);
    },
  };
}
