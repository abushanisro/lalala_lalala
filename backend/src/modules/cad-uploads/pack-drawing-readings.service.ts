import { HttpException, Inject, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';

import { CAD_BUCKET } from './cad-upload.types';
import { CadUploadsService } from './cad-uploads.service';
import { PackDrawingsService, type CadUploadDrawingRow } from './pack-drawings.service';
import { forEachPooled, poolSize } from '../../common/async/pool';
import { AiBudgetExceededException, type AiCaller } from '../../common/ai/ai-budget.service';
import { OBJECT_STORE, type ObjectStore } from '../../common/storage/object-store';
import { DRAWING_READER_VERSION } from '../drawing-readings/drawing-reading';
import { DRAWING_READING_MODEL, DrawingReadingsService } from '../drawing-readings/drawing-readings.service';

/** Which reader a kept reading is of: the model and the version of its answer form. A reading of another reader is taken again. */
export const DRAWING_READER = `${DRAWING_READING_MODEL}:${DRAWING_READER_VERSION}`;
/** The most drawings of one pack that are read: each reading is a call of the strongest model, paid from the person's AI budget. */
export const MAX_PACK_DRAWINGS_READ = 12;

export interface PackReadings {
  /** Every drawing of the pack, as it stands after the reading. */
  drawings: CadUploadDrawingRow[];
  /** Said to the person when not every drawing was read: the AI budget, the number of drawings. Null when all were. */
  note: string | null;
}

const fileName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/**
 * Reads the drawings a CAD pack holds beside its models, for the person who dropped the pack, and keeps each reading with its
 * drawing (migration 1180).
 *
 * Why it exists: a part's material, finish and weight are on its drawing. A pack was planned from its file names alone, and two
 * polycarbonate covers were taken for metal castings. The planner is told what each drawing states only if someone reads it.
 *
 * A reading spends AI, so it is made for a person (their budget pays, as for a drawing sent by hand) and never by the import,
 * which has no one to charge. It is made once: a drawing already read by this reader is not read again, nor is the same file
 * read before by the same organization in another pack. A drawing read by an earlier reader is read again by this one, once, and
 * what the earlier reader read stays on its row beside the new reading. Only drawings kept with a part are read, at most MAX_PACK_DRAWINGS_READ
 * a pack. A drawing that cannot be read has the reason kept on its row; a budget that is used up stops the reading and is said,
 * with nothing kept, so the next ask tries again. Nothing here changes a pack's parts.
 */
/** The AI requests a person may have running at once (AI_MAX_CONCURRENT_PER_USER, common/ai/ai-budget.service.ts): one more is refused. */
const AI_AT_ONCE = poolSize(process.env.AI_MAX_CONCURRENT_PER_USER, 2);
/** Drawings read by the AI at once for one pack: as many as the person may run (DRAWING_READS_AT_ONCE may lower it), never more. */
const DRAWING_READS_AT_ONCE = Math.min(poolSize(process.env.DRAWING_READS_AT_ONCE, AI_AT_ONCE), AI_AT_ONCE);

@Injectable()
export class PackDrawingReadingsService {
  private readonly logger = new Logger(PackDrawingReadingsService.name);
  /** The readings under way, by upload: a second ask for the same pack waits for the first instead of reading every drawing again. */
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
    const reading = this.readAll(uploadId, caller).finally(() => { this.running.delete(key); });
    this.running.set(key, reading);
    return reading;
  }

  private async readAll(uploadId: string, caller: AiCaller): Promise<PackReadings> {
    // Read as the person: an upload of another organization is not found, and nothing of it is read.
    const upload = await this.uploads.get(uploadId, caller.accessToken);
    const rows = await this.uploads.drawings(uploadId, caller.accessToken);
    // The drawings kept with a part, in the order of their paths: the same ones are read whoever asks.
    const kept = rows.filter(row => row.storage_path !== null && row.sha256 !== null);
    const toRead = kept.slice(0, MAX_PACK_DRAWINGS_READ).filter(row => !(row.reading !== null && row.reader === DRAWING_READER));
    let stopped: string | null = null;
    // As many drawings at a time as the person may run AI requests: each reading is a slow AI call of its own, so a pack's take a half (or
    // less, with a higher limit) of the time they did one by one.
    // A stop (no AI budget left, AI off) stops the readings not yet started; each reading is kept on its own drawing's row.
    await forEachPooled(toRead, DRAWING_READS_AT_ONCE, async (row) => {
      try {
        const before = await this.drawings.readBefore(upload.organization_id, row.sha256 ?? '', DRAWING_READER);
        if (before !== null) {
          await this.drawings.keepReading(row.id, { reading: before, reader: DRAWING_READER, readBy: caller.userId });
          return;
        }
        if (stopped !== null) return;                                     // no AI left for this ask: what was read before is still taken
        const bytes = row.storage_path ? await this.objects.get(CAD_BUCKET, row.storage_path) : null;
        if (!bytes) {
          await this.drawings.keepReading(row.id, { error: 'Its stored copy was not found, so it was not read.' });
          return;
        }
        const made = await this.reader.read({ buffer: bytes, originalname: fileName(row.path) }, caller);
        await this.drawings.keepReading(row.id, { reading: made.reading, reader: DRAWING_READER, readBy: caller.userId });
      } catch (error) {
        // The person's AI budget, or AI being off, is not a fault of the drawing: nothing is kept, and the next ask tries again.
        if (error instanceof AiBudgetExceededException || error instanceof ServiceUnavailableException) {
          stopped ??= error.message;
          return;
        }
        const why = error instanceof HttpException ? error.message : 'This drawing could not be read just now.';
        this.logger.warn(`drawing ${row.path} of CAD upload ${uploadId} was not read: ${error instanceof Error ? error.message : String(error)}`);
        await this.drawings.keepReading(row.id, { error: why }).catch(() => undefined);
      }
    });
    const left = kept.length - Math.min(kept.length, MAX_PACK_DRAWINGS_READ);
    const notes = [
      ...(stopped !== null ? [`Not every drawing was read: ${stopped}`] : []),
      ...(left > 0 ? [`The pack holds ${kept.length} drawings kept with parts; the first ${MAX_PACK_DRAWINGS_READ} were read.`] : []),
    ];
    return { drawings: await this.uploads.drawings(uploadId, caller.accessToken), note: notes.length > 0 ? notes.join(' ') : null };
  }
}
