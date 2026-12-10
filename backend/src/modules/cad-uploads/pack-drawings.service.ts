import { createHash } from 'node:crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';

import { CAD_BUCKET, type CadUploadRow } from './cad-upload.types';
import { isParasolidName, isStepName } from './check-upload';
import { IN_BOM, IN_PACK, linesOf, linesOfBom, pairDrawings, type BomPart, type DrawingPairing, type PairableItem, type PairedAmong, type PairedBy } from './pair-drawings';
import { forEachPooled, poolSize } from '../../common/async/pool';
import { pickFromArchive, type LeftWhy } from '../../common/archive/expand-archive';
import { DatabaseService } from '../../common/database/database.service';
import { readAllRows } from '../../common/database/read-all-rows';
import { pickFromArchiveInWorker } from '../../common/heavy-work/heavy-work';
import { RESOURCE_LIMITS } from '../../common/resource-limits';
import { OBJECT_STORE, type ObjectStore } from '../../common/storage/object-store';
import { MAX_CAD_FILE_BYTES } from '../../common/upload-limits';
import { BOMItemsService } from '../bom-items/bom-items.service';
import { AutoFillService } from '../bom-items/services/auto-fill.service';
import { FileStorageService, sentFileName } from '../bom-items/services/file-storage.service';

/** What a drawing in a pack is: the kinds a part's 2D file may be and a drawing reader reads. */
const DRAWING_TYPES: ReadonlyMap<string, string> = new Map([['.pdf', 'application/pdf'], ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg']]);
/** The most drawings of one pack that are unpacked. A pack of more keeps the smallest of them. */
const MAX_PACK_DRAWINGS = 200;
/** The most entries a pack may hold for its drawings to be looked for: the pack gate's own number (cad-upload-runner.ts). */
const MAX_PACK_ENTRIES = 10_000;
const megabytes = (bytes: number): number => Math.round(bytes / 1024 / 1024);

const WHY_LEFT: Readonly<Record<LeftWhy, string>> = {
  encrypted: 'it is encrypted, so it was not read',
  method: 'it is packed in a way that is not read',
  empty: 'it is empty',
  size: `it is larger than ${megabytes(MAX_CAD_FILE_BYTES)} MB, the most one file of a pack may be`,
  count: `the pack holds more than ${MAX_PACK_DRAWINGS} drawings, and the smallest ${MAX_PACK_DRAWINGS} were taken`,
  total: 'the drawings of the pack are together larger than what a pack may unpack to, and the smallest were taken',
  damaged: 'its bytes do not unpack to what the pack says they are',
};

const fileName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
const suffixOf = (path: string): string => /\.[^./]+$/.exec(path)?.[0].toLowerCase() ?? '';
/** Whether a file of a pack is a drawing, by its name. */
export const isDrawingName = (path: string): boolean => DRAWING_TYPES.has(suffixOf(path));

/**
 * Whether a zip holds drawings and no model (STEP or Parasolid), told from the names in its directory. Nothing is unpacked: every
 * file is asked for and none is taken (`maxFiles: 0`), so each is only named. A zip whose directory cannot be read is not one:
 * the pack's own gate says what is wrong with it.
 */
export function isDrawingsOnlyPack(zip: Buffer): boolean {
  const listed = pickFromArchive(zip, { suffixes: [''], maxEntries: MAX_PACK_ENTRIES, maxFiles: 0, maxFileBytes: 0, maxTotalBytes: 0 });
  if (!listed.ok) return false;
  const names = listed.left.map((entry) => entry.name);
  return names.some(isDrawingName) && !names.some((name) => isStepName(name) || isParasolidName(name));
}

/** A drawing of a pack while an upload is in hand: what it is paired with, its bytes while they are needed, and where they are kept. */
export interface PackDrawing {
  /** Where it lies in the pack. */
  path: string;
  sha256: string | null;
  sizeBytes: number | null;
  bytes: Buffer | null;
  pairing: DrawingPairing;
  /** Its copy beside a held upload's work files, until the parts are created. */
  workPath: string | null;
  /** The 2D file of its part, once attached, and that part (the first line, when the part is on several). */
  itemPath: string | null;
  bomItemId: string | null;
  /** What the drawing parser read of it, once asked: the same for every line the part is on. */
  parsed?: Record<string, unknown> | null;
  /** Why a paired drawing is with no part after all: its copy could not be kept, or its part already has a drawing. */
  failed?: string;
}

/** A part the BOM already holds when a pack of drawings alone is sent to it, with the drawing it has, if any. */
export interface BomPartWithDrawing extends BomPart {
  /** Where its 2D file is stored; null when it has none. */
  drawingPath: string | null;
}

/** What became of the drawings of a pack that held no model: each kept with a part the BOM already had, or with none and why. */
export interface DrawingsToParts {
  drawings: PackDrawing[];
  attached: { path: string; part: string; itemIds: string[] }[];
  unattached: { path: string; reason: string }[];
}

/** A row of cad_upload_drawings (migration 1176). */
export interface CadUploadDrawingRow {
  id: string;
  upload_id: string;
  organization_id: string;
  path: string;
  sha256: string | null;
  size_bytes: number | null;
  storage_path: string | null;
  paired_by: PairedBy | null;
  paired_file: string | null;
  paired_definition: string | null;
  paired_name: string | null;
  reason: string | null;
  bom_item_id: string | null;
  created_at: string;
  /** What the drawing reader read off it (migration 1180), with which reader, when and for whom; or why it has no reading. */
  reading: unknown;
  reader: string | null;
  read_at: string | null;
  read_by: string | null;
  read_error: string | null;
  /** The readings the row held before its current one, oldest first, each as it was kept (migration 1196). */
  earlier_readings: Pick<CadUploadDrawingRow, 'reading' | 'reader' | 'read_at' | 'read_by'>[];
}

/**
 * The drawings a CAD pack holds beside its models: found, paired with their parts by name (pair-drawings.ts), and attached to
 * those parts as their 2D files.
 *
 * Why it exists: the import read a pack's STEP files and listed every drawing as "not a STEP file". A part came out with its
 * model and without the one document that states its material, finish and weight.
 *
 * Nothing here can fail an import. A pack's models are what an import is for; a drawing that cannot be read, paired or kept is
 * said on its own row, and every method catches its own failures and logs them.
 *
 * A pack that holds drawings and no model is the second half of the same job: an assembly's models were sent in one zip and its
 * drawings in another. Its drawings are kept with the parts the BOM already holds (`partsOf`, `attachToParts`), by the same
 * pairing and the same attaching. There the drawings are the import, so the one read it rests on (`partsOf`) does throw.
 */
/** PDF drawings parsed at once while a pack's parts are made (DRAWING_PARSES_AT_ONCE, 1 to 16). */
const DRAWING_PARSES_AT_ONCE = poolSize(process.env.DRAWING_PARSES_AT_ONCE, 4);

@Injectable()
export class PackDrawingsService {
  private readonly logger = new Logger(PackDrawingsService.name);

  constructor(
    private readonly database: DatabaseService,
    private readonly bomItems: BOMItemsService,
    private readonly files: FileStorageService,
    private readonly autoFill: AutoFillService,
    @Inject(OBJECT_STORE) private readonly objects: ObjectStore,
  ) {}

  private get admin() {
    return this.database.getPrivilegedClient('cad-upload runner: keep the drawings found in a queued CAD upload');
  }

  private workPrefix(row: Pick<CadUploadRow, 'id' | 'organization_id'>): string {
    return `cad-uploads/${row.organization_id}/${row.id}/drawings/`;
  }

  private warn(what: string, row: Pick<CadUploadRow, 'id'>, error: unknown): void {
    this.logger.warn(`${what} of CAD upload ${row.id}: ${error instanceof Error ? error.message : String(error)}`);
  }

  /**
   * The drawings in a pack, each paired with its part or not. `zip` are the pack's bytes; `items` the lines the import makes (or
   * the parts its BOM already holds, with `among` saying so); `usedBytes` what the pack's models already unpacked
   * to, so models and drawings together stay within what one pack may. Only the drawings are unpacked, in a worker; one that
   * cannot be is listed with why.
   */
  async read(row: CadUploadRow, zip: Buffer, items: readonly PairableItem[], usedBytes: number, among: PairedAmong = IN_PACK): Promise<PackDrawing[]> {
    try {
      const archive = await pickFromArchiveInWorker(zip, {
        suffixes: [...DRAWING_TYPES.keys()],
        maxEntries: MAX_PACK_ENTRIES,
        maxFiles: MAX_PACK_DRAWINGS,
        maxFileBytes: MAX_CAD_FILE_BYTES,
        maxTotalBytes: Math.max(0, RESOURCE_LIMITS.archiveMaxExpandedBytes - usedBytes),
      });
      if (!archive.ok) {
        this.logger.warn(`The drawings of CAD upload ${row.id} were not looked for: ${archive.message}`);
        return [];
      }
      // A path is in a pack once; a pack written with the same path twice keeps the first.
      const picked = [...new Map(archive.picked.map((entry) => [entry.path, entry])).values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
      const pairingOf = new Map(pairDrawings(picked.map((entry) => entry.path), items, among).map((pairing) => [pairing.path, pairing]));
      const drawings = picked.map((entry): PackDrawing => ({
        path: entry.path, sha256: createHash('sha256').update(entry.bytes).digest('hex'), sizeBytes: entry.bytes.length, bytes: entry.bytes,
        pairing: pairingOf.get(entry.path) ?? { path: entry.path, paired: false, reason: among.none },
        workPath: null, itemPath: null, bomItemId: null,
      }));
      const taken = new Set(drawings.map((drawing) => drawing.path));
      for (const left of archive.left) {
        if (taken.has(left.path)) continue;
        taken.add(left.path);
        drawings.push({ path: left.path, sha256: null, sizeBytes: null, bytes: null, pairing: { path: left.path, paired: false, reason: WHY_LEFT[left.why] }, workPath: null, itemPath: null, bomItemId: null });
      }
      return drawings;
    } catch (error) {
      this.warn('The drawings were not read', row, error);
      return [];
    }
  }

  /**
   * The drawings a held upload's reading kept, with their bytes back in hand, for the parts that are now being created. Null when
   * there is nothing to go by: the upload was read before drawings were looked for, or by a reader that does not look for them, or
   * a kept copy is gone. The caller then reads them from the pack itself.
   */
  async kept(row: CadUploadRow): Promise<PackDrawing[] | null> {
    try {
      const { data, error } = await this.admin.from('cad_upload_drawings').select('*').eq('upload_id', row.id).order('path', { ascending: true });
      if (error) throw new Error(error.message);
      const rows = data as CadUploadDrawingRow[];
      if (rows.length === 0) return null;
      const drawings: PackDrawing[] = [];
      for (const stored of rows) {
        const pairing: DrawingPairing = stored.paired_by
          ? { path: stored.path, paired: true, by: stored.paired_by, target: { file: stored.paired_file, definition: stored.paired_definition, name: stored.paired_name ?? '' } }
          : { path: stored.path, paired: false, reason: stored.reason ?? 'no part or model file of the pack shares its name' };
        const held = stored.storage_path?.startsWith(this.workPrefix(row)) ? stored.storage_path : null;
        const bytes = held ? await this.objects.get(CAD_BUCKET, held) : null;
        if (pairing.paired && !bytes) return null;
        drawings.push({ path: stored.path, sha256: stored.sha256, sizeBytes: stored.size_bytes, bytes, pairing, workPath: held, itemPath: null, bomItemId: null });
      }
      return drawings;
    } catch (error) {
      this.warn('The kept drawings were not read', row, error);
      return null;
    }
  }

  /**
   * A held upload's drawings, kept until it is approved: the paired ones are stored beside its other work files, and every one has
   * its row, so what the pack's drawings are is known while the person decides what to make of the pack.
   */
  async keep(row: CadUploadRow, drawings: PackDrawing[]): Promise<void> {
    for (const drawing of drawings) {
      if (!drawing.pairing.paired || !drawing.bytes || !drawing.sha256) continue;
      const path = `${this.workPrefix(row)}${drawing.sha256}${suffixOf(drawing.path)}`;
      try {
        await this.objects.put(CAD_BUCKET, path, drawing.bytes, { upsert: true });
        drawing.workPath = path;
      } catch (error) {
        drawing.failed = 'its copy could not be kept';
        this.warn(`${drawing.path} was not kept`, row, error);
      }
    }
    await this.save(row, drawings);
  }

  /**
   * Which drawing goes on which line: a line's key -> the drawing paired with it. A drawing paired with a part itself comes before
   * the drawing of the assembly file that part is the main part of: a part with a drawing of its own keeps that one.
   */
  byLine(drawings: readonly PackDrawing[], items: readonly Pick<PairableItem, 'key' | 'file' | 'definition'>[]): Map<string, PackDrawing> {
    const of = new Map<string, PackDrawing>();
    const ofPart = (drawing: PackDrawing): number => (drawing.pairing.paired && drawing.pairing.target.file === null ? 0 : 1);
    for (const drawing of [...drawings].sort((a, b) => ofPart(a) - ofPart(b))) {
      if (!drawing.pairing.paired || !drawing.bytes) continue;
      for (const key of linesOf(drawing.pairing.target, items)) if (!of.has(key)) of.set(key, drawing);
    }
    return of;
  }

  /**
   * Parses every PDF drawing about to be attached (the drawing parser, as `attach` would one at a time), a few at once: each parse is a
   * slow call of its own, and `attach` then finds it done. A drawing the parser cannot read is attached without a reading, as before.
   */
  async parseAll(row: CadUploadRow, drawings: readonly { drawing: PackDrawing; partNumber: string }[]): Promise<void> {
    const todo = drawings.filter(({ drawing }) => drawing.bytes && drawing.parsed === undefined && suffixOf(drawing.path) === '.pdf');
    await forEachPooled(todo, DRAWING_PARSES_AT_ONCE, async ({ drawing, partNumber }) => {
      if (drawing.parsed !== undefined || !drawing.bytes) return;
      drawing.parsed = null;
      drawing.parsed = await this.autoFill.analyzeDrawing(drawing.bytes, partNumber)
        .then((read) => read as unknown as Record<string, unknown>)
        .catch((error: unknown) => { this.warn(`${drawing.path} was not parsed`, row, error); return null; });
    });
  }

  /**
   * Attaches a drawing to a part that was just created, as its 2D file. Stored once and shared by every line the part is on, as a
   * part's model is. A PDF is also given to the drawing parser, as one sent by hand is (the file upload route): what it reads is
   * kept with the part. A failure leaves the part without its drawing and is said on the drawing's row. Answers whether the part
   * now has the drawing.
   */
  async attach(row: CadUploadRow, drawing: PackDrawing, item: { id: string; partNumber: string }): Promise<boolean> {
    if (!drawing.bytes) return false;
    try {
      if (!drawing.itemPath) {
        const name = fileName(drawing.path);
        const uploaded = await this.files.uploadFile(
          { fieldname: 'file2d', originalname: name, encoding: '7bit', mimetype: DRAWING_TYPES.get(suffixOf(name)) ?? 'application/pdf', size: drawing.bytes.length, buffer: drawing.bytes },
          '2d',
          row.created_by,
          row.project_id ?? '',
          item.id,
        );
        drawing.itemPath = uploaded.storagePath;
        drawing.bomItemId = item.id;
      }
      if (drawing.parsed === undefined) {
        drawing.parsed = null;
        if (suffixOf(drawing.path) === '.pdf') {
          // Not fatal, as in the upload route: a drawing the parser cannot read, or a parser that is away, never keeps the file from its part.
          drawing.parsed = await this.autoFill.analyzeDrawing(drawing.bytes, item.partNumber)
            .then((read) => read as unknown as Record<string, unknown>)
            .catch((error: unknown) => { this.warn(`${drawing.path} was not parsed`, row, error); return null; });
        }
      }
      await this.bomItems.setFile2dPathForUpload(item.id, drawing.itemPath, drawing.parsed ?? undefined);
      return true;
    } catch (error) {
      if (!drawing.bomItemId) drawing.failed = 'its copy could not be kept with the part';
      this.warn(`${drawing.path} was not attached`, row, error);
      return false;
    }
  }

  /**
   * The parts of a BOM, in the order they were made (an import makes an assembly before its parts), each with the name its 3D
   * model was sent under and the drawing it already has. Unlike the rest of this service it throws when they cannot be read: with
   * no model in the pack, these parts are all its drawings can go to, and the caller's attempt is tried again.
   */
  async partsOf(bomId: string): Promise<BomPartWithDrawing[]> {
    interface Row { id: string; name: string; part_number: string | null; parent_item_id: string | null; quantity: number | null; file_3d_path: string | null; file_step_path: string | null; file_2d_path: string | null }
    const { data, error } = await readAllRows<Row>((from, to) => this.admin.from('bom_items')
      .select('id, name, part_number, parent_item_id, quantity, file_3d_path, file_step_path, file_2d_path')
      .eq('bom_id', bomId)
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
      .range(from, to));
    if (error) throw new Error(`could not read the parts of the BOM: ${error.message}`);
    return data.map((part) => {
      // A model kept as a mesh has the STEP it was made from beside it: that file is the one the part was sent as.
      const modelPath = part.file_step_path ?? part.file_3d_path;
      return {
        id: part.id, parentId: part.parent_item_id, name: part.name, partNumber: part.part_number, quantity: part.quantity ?? 1,
        modelFile: modelPath ? sentFileName(modelPath) : null, modelPath, drawingPath: part.file_2d_path,
      };
    });
  }

  /** Whether the file stored at `path` is this drawing, byte for byte. A file that cannot be read is taken for another. */
  private async isStoredAt(drawing: PackDrawing, path: string): Promise<boolean> {
    try {
      const stored = await this.files.download(path);
      return stored !== null && drawing.sha256 !== null && createHash('sha256').update(stored).digest('hex') === drawing.sha256;
    } catch {
      return false;
    }
  }

  /**
   * The drawings of a pack that holds no model, kept with the parts its BOM already holds: read and paired as a pack's own are
   * (`read`, with the BOM's parts in place of the pack's lines), and attached as they are (`attach`), stored once for a part
   * that is on several lines.
   *
   * A part that already has a drawing keeps it: nothing here replaces a file someone put with a part. The new drawing is then
   * with no part, and says so. One exception is no replacement at all: when the drawing the part has is this very file (the same
   * pack sent again, or an attempt that was cut short and is run again), the drawing counts as kept with the part and is not
   * stored a second time.
   */
  async attachToParts(row: CadUploadRow, zip: Buffer, parts: readonly BomPartWithDrawing[]): Promise<DrawingsToParts> {
    const lines = linesOfBom(parts);
    const drawings = await this.read(row, zip, lines, 0, IN_BOM);
    const partOf = new Map(parts.map((part) => [part.id, part]));
    const itemsOf = new Map<PackDrawing, string[]>();
    const keptBy = new Map<PackDrawing, string>();
    for (const [itemId, drawing] of this.byLine(drawings, lines)) {
      const part = partOf.get(itemId);
      if (!part) continue;
      let has = false;
      if (part.drawingPath === null) {
        has = await this.attach(row, drawing, { id: part.id, partNumber: part.partNumber ?? '' });
      } else if (await this.isStoredAt(drawing, part.drawingPath)) {
        has = true;
        drawing.itemPath ??= part.drawingPath;
        drawing.bomItemId ??= part.id;
      } else {
        keptBy.set(drawing, part.name);
      }
      if (has) itemsOf.set(drawing, [...(itemsOf.get(drawing) ?? []), part.id]);
    }
    const attached: DrawingsToParts['attached'] = [];
    const unattached: DrawingsToParts['unattached'] = [];
    for (const drawing of drawings) {
      if (!drawing.pairing.paired) {
        unattached.push({ path: drawing.path, reason: drawing.pairing.reason });
        continue;
      }
      const itemIds = itemsOf.get(drawing);
      if (itemIds) {
        // Its row names a part that has it: the first, when the copy was stored for a line that did not take it after all.
        if (drawing.bomItemId === null || !itemIds.includes(drawing.bomItemId)) drawing.bomItemId = itemIds[0];
        delete drawing.failed;
        attached.push({ path: drawing.path, part: drawing.pairing.target.name, itemIds });
        continue;
      }
      // Paired, and with no part after all: its part keeps the drawing it has, or the copy could not be kept. A copy that was
      // stored and then set on no part is no part's file: it is removed, and the row does not name it.
      if (drawing.itemPath !== null) await this.files.removeUnreferencedFiles([drawing.itemPath]).catch((error: unknown) => { this.warn(`The unused copy of ${drawing.path} was not removed`, row, error); });
      drawing.itemPath = null;
      drawing.bomItemId = null;
      const holder = keptBy.get(drawing);
      drawing.failed = holder !== undefined ? `${holder} already has a drawing: a part keeps one drawing` : (drawing.failed ?? 'its copy could not be kept with the part');
      unattached.push({ path: drawing.path, reason: drawing.failed });
    }
    return { drawings, attached, unattached };
  }

  /** The upload's drawings as its rows say them, replacing what an earlier attempt wrote. */
  async save(row: CadUploadRow, drawings: readonly PackDrawing[]): Promise<void> {
    try {
      const cleared = await this.admin.from('cad_upload_drawings').delete().eq('upload_id', row.id);
      if (cleared.error) throw new Error(cleared.error.message);
      if (drawings.length === 0) return;
      const { error } = await this.admin.from('cad_upload_drawings').insert(drawings.map((drawing) => {
        const storagePath = drawing.pairing.paired ? (drawing.itemPath ?? drawing.workPath) : null;
        return {
          upload_id: row.id,
          organization_id: row.organization_id,
          path: drawing.path,
          sha256: drawing.sha256,
          size_bytes: drawing.sizeBytes,
          storage_path: storagePath,
          paired_by: drawing.pairing.paired ? drawing.pairing.by : null,
          paired_file: drawing.pairing.paired ? drawing.pairing.target.file : null,
          paired_definition: drawing.pairing.paired ? drawing.pairing.target.definition : null,
          paired_name: drawing.pairing.paired ? drawing.pairing.target.name : null,
          reason: drawing.pairing.paired ? (storagePath ? null : (drawing.failed ?? 'its copy could not be kept')) : drawing.pairing.reason,
          bom_item_id: drawing.pairing.paired ? drawing.bomItemId : null,
        };
      }));
      if (error) throw new Error(error.message);
    } catch (error) {
      this.warn('The drawings were not recorded', row, error);
    }
  }

  /** The parts are created: the rows name them, and the copies kept for the approval are no longer needed. */
  async settle(row: CadUploadRow, drawings: readonly PackDrawing[]): Promise<void> {
    await this.save(row, drawings);
    const work = drawings.flatMap((drawing) => (drawing.workPath ? [drawing.workPath] : []));
    if (work.length === 0) return;
    await this.objects.remove(CAD_BUCKET, [...new Set(work)]).catch((error: unknown) => { this.warn('The kept copies of the drawings were not removed', row, error); });
  }

  /**
   * Forgets an upload's drawings: its rows, and the copies kept for an approval. Before a pack is read again, and when a held
   * upload nobody approved is swept. A drawing that is a part's 2D file is the part's, and goes when the part does.
   */
  async clear(row: Pick<CadUploadRow, 'id' | 'organization_id'>): Promise<void> {
    try {
      const { data, error } = await this.admin.from('cad_upload_drawings').select('storage_path').eq('upload_id', row.id);
      if (error) throw new Error(error.message);
      const rows = data as Pick<CadUploadDrawingRow, 'storage_path'>[];
      if (rows.length === 0) return;
      const work = rows.flatMap((stored) => (stored.storage_path?.startsWith(this.workPrefix(row)) ? [stored.storage_path] : []));
      if (work.length > 0) await this.objects.remove(CAD_BUCKET, [...new Set(work)]);
      const cleared = await this.admin.from('cad_upload_drawings').delete().eq('upload_id', row.id);
      if (cleared.error) throw new Error(cleared.error.message);
    } catch (error) {
      this.warn('The drawings were not cleared', row, error);
    }
  }

  /**
   * The reading of the same file made before for this organization by this reader, or null: a drawing sent again in another pack,
   * or dropped again, is not read (and paid for) twice.
   */
  async readBefore(organizationId: string, sha256: string, reader: string): Promise<unknown> {
    const { data, error } = await this.admin.from('cad_upload_drawings').select('reading')
      .eq('organization_id', organizationId).eq('sha256', sha256).eq('reader', reader).not('reading', 'is', null).order('read_at', { ascending: false }).limit(1);
    if (error) throw new Error(`Could not look for an earlier reading: ${error.message}`);
    return (data as { reading: unknown }[])[0]?.reading ?? null;
  }

  /**
   * Keeps what a drawing's reading came to on its row: the reading with its reader, or why it has none. A reading the row already holds is never lost
   * (migration 1196): one of another reader goes to earlier_readings when a new reading takes its place, and a reading that failed leaves it in use.
   */
  async keepReading(rowId: string, kept: { reading: unknown; reader: string; readBy: string } | { error: string }): Promise<void> {
    const found = await this.admin.from('cad_upload_drawings').select('reading, reader, read_at, read_by, earlier_readings').eq('id', rowId).maybeSingle();
    if (found.error) throw new Error(`Could not keep the reading: ${found.error.message}`);
    const held = found.data as Pick<CadUploadDrawingRow, 'reading' | 'reader' | 'read_at' | 'read_by' | 'earlier_readings'> | null;
    const before = held && held.reading != null ? { reading: held.reading, reader: held.reader, read_at: held.read_at, read_by: held.read_by } : null;
    if (!('reading' in kept) && before) return;
    const patch = 'reading' in kept
      ? {
          reading: kept.reading, reader: kept.reader, read_at: new Date().toISOString(), read_by: kept.readBy, read_error: null,
          ...(before && before.reader !== kept.reader ? { earlier_readings: [...(held?.earlier_readings ?? []), before] } : {}),
        }
      : { reading: null, reader: null, read_at: null, read_by: null, read_error: kept.error.slice(0, 500) };
    const { error } = await this.admin.from('cad_upload_drawings').update(patch).eq('id', rowId);
    if (error) throw new Error(`Could not keep the reading: ${error.message}`);
  }

  /**
   * The files a pack's reading left out, without its drawings: each of those has its own row, which says what became of it, so
   * "not a STEP file" is no longer said of a drawing that is with its part.
   */
  withoutDrawings<T extends { path: string }>(skipped: readonly T[], drawings: readonly PackDrawing[]): T[] {
    const paths = new Set(drawings.map((drawing) => drawing.path));
    return skipped.filter((entry) => !paths.has(entry.path));
  }
}
