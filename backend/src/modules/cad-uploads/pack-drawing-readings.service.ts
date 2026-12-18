import {
  HttpException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';

import { CAD_BUCKET } from './cad-upload.types';
import { CadUploadsService } from './cad-uploads.service';
import { PackDrawingsService, type CadUploadDrawingRow } from './pack-drawings.service';
import { forEachPooled, poolSize } from '../../common/async/pool';
import {
  AiBudgetExceededException,
  type AiCaller,
} from '../../common/ai/ai-budget.service';
import { OBJECT_STORE, type ObjectStore } from '../../common/storage/object-store';
import { DRAWING_READER_VERSION } from '../drawing-readings/drawing-reading';
import {
  DRAWING_READING_MODEL,
  DrawingReadingsService,
} from '../drawing-readings/drawing-readings.service';

export const DRAWING_READER = `${DRAWING_READING_MODEL}:${DRAWING_READER_VERSION}`;
export const MAX_PACK_DRAWINGS_READ = 12;

export interface PackReadings {
  drawings: CadUploadDrawingRow[];
  note: string | null;
}

const fileName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

const AI_AT_ONCE = poolSize(process.env.AI_MAX_CONCURRENT_PER_USER, 2);
const DRAWING_READS_AT_ONCE = Math.min(
  poolSize(process.env.DRAWING_READS_AT_ONCE, AI_AT_ONCE),
  AI_AT_ONCE,
);

@Injectable()
export class PackDrawingReadingsService {
  private readonly logger = new Logger(PackDrawingReadingsService.name);
  private readonly running = new Map<string, Promise<PackReadings>>();

  constructor(
    private readonly uploads: CadUploadsService,
    private readonly drawings: PackDrawingsService,
    private readonly reader: DrawingReadingsService,
    @Inject(OBJECT_STORE) private readonly objects: ObjectStore,
  ) {}

  read(uploadId: string, caller: AiCaller): Promise<PackReadings> {
    const key = `${caller.organizationId}:${uploadId}`;
    const under = this.running.get(key);
    if (under) return under;
    const reading = this.readAll(uploadId, caller).finally(() => {
      this.running.delete(key);
    });
    this.running.set(key, reading);
    return reading;
  }

  private async readAll(uploadId: string, caller: AiCaller): Promise<PackReadings> {
    const upload = await this.uploads.get(uploadId, caller.accessToken);
    const rows = await this.uploads.drawings(uploadId, caller.accessToken);
    const kept = rows.filter((row) => row.storage_path !== null && row.sha256 !== null);
    const toRead = kept
      .slice(0, MAX_PACK_DRAWINGS_READ)
      .filter((row) => !(row.reading !== null && row.reader === DRAWING_READER));
    let stopped: string | null = null;
    await forEachPooled(toRead, DRAWING_READS_AT_ONCE, async (row) => {
      try {
        const before = await this.drawings.readBefore(
          upload.organization_id,
          row.sha256 ?? '',
          DRAWING_READER,
        );
        if (before !== null) {
          await this.drawings.keepReading(row.id, {
            reading: before,
            reader: DRAWING_READER,
            readBy: caller.userId,
          });
          return;
        }
        if (stopped !== null) return;
        const bytes = row.storage_path
          ? await this.objects.get(CAD_BUCKET, row.storage_path)
          : null;
        if (!bytes) {
          await this.drawings.keepReading(row.id, {
            error: 'Its stored copy was not found, so it was not read.',
          });
          return;
        }
        const made = await this.reader.read(
          { buffer: bytes, originalname: fileName(row.path) },
          caller,
        );
        await this.drawings.keepReading(row.id, {
          reading: made.reading,
          reader: DRAWING_READER,
          readBy: caller.userId,
        });
      } catch (error) {
        if (
          error instanceof AiBudgetExceededException ||
          error instanceof ServiceUnavailableException
        ) {
          stopped ??= error.message;
          return;
        }
        const why =
          error instanceof HttpException
            ? error.message
            : 'This drawing could not be read just now.';
        this.logger.warn(
          `drawing ${row.path} of CAD upload ${uploadId} was not read: ${error instanceof Error ? error.message : String(error)}`,
        );
        await this.drawings.keepReading(row.id, { error: why }).catch(() => undefined);
      }
    });
    const left = kept.length - Math.min(kept.length, MAX_PACK_DRAWINGS_READ);
    const notes = [
      ...(stopped !== null ? [`Not every drawing was read: ${stopped}`] : []),
      ...(left > 0
        ? [
            `The pack holds ${kept.length} drawings kept with parts; the first ${MAX_PACK_DRAWINGS_READ} were read.`,
          ]
        : []),
    ];
    return {
      drawings: await this.uploads.drawings(uploadId, caller.accessToken),
      note: notes.length > 0 ? notes.join(' ') : null,
    };
  }
}
