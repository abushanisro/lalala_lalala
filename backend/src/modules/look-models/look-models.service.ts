import { createHash } from 'crypto';

import { BadGatewayException, ConflictException, HttpException, HttpStatus, Inject, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { GeneratorError, IMAGE_TO_3D, type GenerationState, type ImageTo3dProvider } from './image-to-3d.provider';
import {
  MAX_LOOK_BYTES, MAX_PICTURE_BYTES, countStarted, dayStart, givenUp, glbProblem, isLookFileOf, isPicture, pictureTypeOf, reusable, shownLook, stateOf,
  type LookRow, type LookState,
} from './look-model';
import { LookModelStore, type LookPart } from './look-model.store';
import { AuditService } from '../../common/audit/audit.service';
import { FileStorageService } from '../bom-items/services/file-storage.service';
import { SIGNED_URL_TTL_SEC, getReusableSignedUrl, rememberSignedUrl } from '../bom-items/services/signed-url-cache';

/** Who asks: the signed-in person, their organization for the request, and their own database token (row-level security decides every read and write). */
export interface LookCaller { userId: string; organizationId: string; token: string }

/** The looks one organization may ask for in a UTC day when LOOK_MODELS_PER_DAY is not set. Each one is minutes of the generator's time. */
export const DEFAULT_LOOKS_PER_DAY = 50;

/** The stored mesh of a deleted part: its own look folder, whatever part that was. */
const A_LOOK_FILE = /\/bom-items\/[0-9a-f-]{36}\/look\/[^/]+\.glb$/;

const refusal = (status: HttpStatus, code: string, message: string): HttpException => new HttpException({ message, code }, status);

/**
 * A part's look: asks the image-to-3D generator (our own look engine: an open model on our own machines) for a mesh of the part's
 * picture, and keeps the mesh with the part once it is made.
 *
 * Nothing waits for the generator. Asking answers at once with a look being made; the generator's own id of the request is kept in
 * the look's row, and every later read asks the generator where it stands and stores the mesh when it is done. So a restart of the
 * backend loses nothing, and no token is held past the request that brought it.
 *
 * The generator's time is guarded three ways: one look is being made for a part at a time (the database's unique index), a look of
 * the same picture is handed out again instead of made again, and an organization has a number of looks a day.
 *
 * A look is shown only. Nothing here reads a size, an area or a volume from the mesh, and nothing here touches the part's record:
 * the cost stays the cost engines' own, from the solid.
 */
@Injectable()
export class LookModelsService {
  private readonly logger = new Logger(LookModelsService.name);
  private readonly perDay: number;
  /** The looks this process is finishing now: two reads arriving together fetch and store a mesh once. */
  private readonly settling = new Map<string, Promise<void>>();

  constructor(
    private readonly store: LookModelStore,
    private readonly files: FileStorageService,
    private readonly audit: AuditService,
    config: ConfigService,
    @Inject(IMAGE_TO_3D) private readonly provider: ImageTo3dProvider | null,
  ) {
    const perDay = Number(config.get('LOOK_MODELS_PER_DAY') ?? DEFAULT_LOOKS_PER_DAY);
    this.perDay = Number.isFinite(perDay) && perDay >= 0 ? Math.floor(perDay) : DEFAULT_LOOKS_PER_DAY;
  }

  /** What the page shows of a part's look. A look being made is asked after at the generator, and its mesh stored when it is done. */
  async latest(bomItemId: string, caller: LookCaller): Promise<LookState> {
    const part = await this.store.part(bomItemId, caller.token);
    let rows = await this.store.list(bomItemId, caller.token);
    const making = rows.find(row => row.status === 'generating');
    if (making) {
      await this.settle(making, part, caller);
      rows = await this.store.list(bomItemId, caller.token);
    }
    return this.state(rows, part, caller);
  }

  /**
   * Asks for a look of the part from its stored picture, and answers at once. A look being made, or (unless `again`) a ready look of
   * the same picture, is handed out instead of a new one being made.
   */
  async make(bomItemId: string, caller: LookCaller, again = false): Promise<LookState & { reused: boolean }> {
    const provider = this.provider;
    if (!provider) throw new ServiceUnavailableException({ message: 'The 3D look is not set up on this server.', code: 'LOOK_MODELS_OFF' });
    const part = await this.store.part(bomItemId, caller.token);
    const type = pictureTypeOf(part.picturePath);
    if (!part.picturePath || !type) throw new ConflictException({ message: 'This part has no picture to make a 3D look from. Add a PNG or JPEG picture of it.', code: 'look_no_picture' });
    const bytes = await this.files.download(part.picturePath);
    if (!bytes) throw new ConflictException({ message: "The part's picture is not stored on this server.", code: 'look_no_picture' });
    if (bytes.length > MAX_PICTURE_BYTES) throw new ConflictException({ message: `The part's picture is larger than ${MAX_PICTURE_BYTES / 1024 / 1024} MB. Add a smaller one.`, code: 'look_picture_too_large' });
    if (!isPicture(bytes, type)) throw new ConflictException({ message: "The part's picture is not a PNG or JPEG picture.", code: 'look_no_picture' });
    const pictureSha256 = createHash('sha256').update(bytes).digest('hex');

    const rows = await this.store.list(bomItemId, caller.token);
    const same = reusable(rows, pictureSha256);
    if (same && (same.status === 'generating' || !again)) return { ...(await this.state(rows, part, caller)), reused: true };

    // Asked before anything is kept: a generator that is not running makes no look, and leaves no failed one behind.
    const { model } = await provider.describe().catch((error: unknown) => { throw this.notStarted(error, bomItemId, provider.name); });

    await this.sweep(part.organizationId, caller);
    const asked = countStarted(await this.store.askedSince(part.organizationId, dayStart(new Date()), caller.token));
    if (asked >= this.perDay) {
      throw refusal(HttpStatus.TOO_MANY_REQUESTS, 'look_daily_limit', `Your organization has made its ${this.perDay} 3D looks for today. It resets at 00:00 UTC.`);
    }

    const look = await this.store.begin(
      { bomItemId, organizationId: part.organizationId, userId: caller.userId, provider: provider.name, model, picturePath: part.picturePath, pictureSha256 },
      caller.token,
    );
    // Another request took the part's place between the read and the write: its look is the one.
    if (!look) return { ...(await this.state(await this.store.list(bomItemId, caller.token), part, caller)), reused: true };

    try {
      const { requestId } = await provider.start({ bytes, type }, look.id);
      await this.store.sent(look.id, requestId, caller.token);
    } catch (error) {
      const refused = this.notStarted(error, bomItemId, provider.name);
      await this.store.fail(look.id, (refused.getResponse() as { message: string }).message, caller.token).catch(() => undefined);
      await this.audit.recordBestEffort({ action: 'look_model.failed', targetType: 'bom_items', targetId: bomItemId, organizationId: part.organizationId, outcome: 'error', meta: { lookId: look.id, provider: provider.name, reason: error instanceof GeneratorError ? error.reason : 'unreachable' } });
      throw refused;
    }
    await this.audit.recordBestEffort({ action: 'look_model.requested', targetType: 'bom_items', targetId: bomItemId, organizationId: part.organizationId, outcome: 'ok', meta: { lookId: look.id, provider: provider.name, model, again } });
    return { ...(await this.state(await this.store.list(bomItemId, caller.token), part, caller)), reused: false };
  }

  /** The generator did not take the request: what it said goes to the log, and the person is told what to do. */
  private notStarted(error: unknown, bomItemId: string, provider: string): HttpException {
    const why = error instanceof GeneratorError ? error : new GeneratorError(error instanceof Error ? error.message : String(error), 'unreachable');
    this.logger.warn(`a look of part ${bomItemId} was not started at ${provider}: ${why.reason}: ${why.message}`);
    if (why.reason === 'refused' || why.reason === 'bad_answer') return new BadGatewayException({ message: words(why), code: 'look_generator_refused' });
    return new ServiceUnavailableException({ message: words(why), code: why.reason === 'busy' ? 'look_generator_busy' : 'look_generator_unreachable' });
  }

  private async state(rows: LookRow[], part: LookPart, caller: LookCaller): Promise<LookState> {
    const shown = shownLook(rows);
    // A link is made only to a mesh in the part's own look folder, whatever a row says.
    const url = shown?.filePath && isLookFileOf(part.id, shown.filePath) ? await this.link(shown.filePath, caller.userId) : null;
    return stateOf(rows, part, this.provider !== null, url);
  }

  /** The same link again while it has plenty of life left, so the browser's cache answers a repeat view (and a poll does not reload the mesh). */
  private async link(path: string, userId: string): Promise<string> {
    const key = `${userId}:${path}`;
    const reused = getReusableSignedUrl(key);
    if (reused) return reused;
    const url = await this.files.getSignedUrl(path, SIGNED_URL_TTL_SEC);
    rememberSignedUrl(key, url, SIGNED_URL_TTL_SEC);
    return url;
  }

  private settle(look: LookRow, part: LookPart, caller: LookCaller): Promise<void> {
    const running = this.settling.get(look.id);
    if (running) return running;
    const work = this.settleOnce(look, part, caller)
      .catch((error: unknown) => { this.logger.warn(`look ${look.id} was not settled: ${error instanceof Error ? error.message : String(error)}`); })
      .finally(() => { this.settling.delete(look.id); });
    this.settling.set(look.id, work);
    return work;
  }

  /** One asking after a look being made: given up when it is too old, left alone while the generator works, failed or stored when it is done. */
  private async settleOnce(look: LookRow, part: LookPart, caller: LookCaller): Promise<void> {
    const late = givenUp(look, new Date());
    if (late) {
      await this.store.fail(look.id, late, caller.token);
      return;
    }
    const provider = this.provider;
    // Not sent yet (the request that asked is still sending it), or made by a generator this server no longer has: nothing to ask.
    if (!look.requestId || !provider || provider.name !== look.provider) return;

    let at: GenerationState;
    try {
      at = await provider.check(look.requestId);
    } catch (error) {
      // The generator could not be asked just now. The look stays as it is, and the next read asks again.
      this.logger.warn(`look ${look.id}: ${provider.name} could not be asked: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    if (at.state === 'running') return;
    if (at.state === 'failed') {
      await this.failed(look, part, at.reason, 'generator', caller);
      return;
    }

    let bytes: Buffer;
    try {
      bytes = await provider.fetchMesh(at.meshUrl, MAX_LOOK_BYTES);
    } catch (error) {
      // A mesh that may not be fetched (another host, a redirect, too large) never will be; one that could not be reached is tried again.
      if (error instanceof GeneratorError && error.reason !== 'unreachable') await this.failed(look, part, "The 3D generator's mesh could not be fetched.", error.reason, caller);
      else this.logger.warn(`look ${look.id}: the mesh could not be fetched: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    const problem = glbProblem(bytes);
    if (problem) {
      await this.failed(look, part, `The 3D generator's mesh could not be kept: ${problem}.`, 'bad_mesh', caller);
      return;
    }

    const projectId = await this.store.projectOf(part.bomId, caller.token);
    const stored = await this.files.uploadFile(
      { fieldname: 'look', originalname: 'look.glb', encoding: '7bit', mimetype: 'model/gltf-binary', size: bytes.length, buffer: bytes },
      'look', caller.userId, projectId, part.id,
    );
    const kept = await this.store.finish(look.id, { path: stored.storagePath, bytes: bytes.length }, caller.token).catch(async (error: unknown) => {
      await this.files.deleteFile(stored.storagePath).catch(() => undefined);
      throw error;
    });
    if (!kept) {
      // Another backend process finished this look first: its mesh is the one kept, ours is not needed.
      await this.files.deleteFile(stored.storagePath).catch(() => undefined);
      return;
    }
    await this.audit.recordBestEffort({ action: 'look_model.ready', targetType: 'bom_items', targetId: part.id, organizationId: part.organizationId, outcome: 'ok', meta: { lookId: look.id, provider: look.provider, model: look.model, sizeBytes: bytes.length } });
    await provider.forget(look.requestId).catch(() => undefined);
    await this.replaceEarlier(look.id, part, caller);
  }

  private async failed(look: LookRow, part: LookPart, reason: string, cause: string, caller: LookCaller): Promise<void> {
    await this.store.fail(look.id, reason, caller.token);
    await this.audit.recordBestEffort({ action: 'look_model.failed', targetType: 'bom_items', targetId: part.id, organizationId: part.organizationId, outcome: 'error', meta: { lookId: look.id, provider: look.provider, reason: cause } });
  }

  /** A part keeps one mesh: the earlier looks' files are deleted, the file first, so a row never names a mesh that is still stored after it says removed. */
  private async replaceEarlier(newestId: string, part: LookPart, caller: LookCaller): Promise<void> {
    const rows = await this.store.list(part.id, caller.token);
    for (const old of rows) {
      if (old.id === newestId || old.status !== 'ready' || !old.filePath) continue;
      try {
        if (isLookFileOf(part.id, old.filePath)) await this.files.deleteFile(old.filePath);
        await this.store.removed(old.id, caller.token);
      } catch (error) {
        this.logger.warn(`look ${old.id}: its replaced mesh was not removed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  /**
   * The looks of the organization's deleted parts are closed: a stored mesh is deleted, a look still being made is given up. A part
   * can go with its BOM or its project, in the database, so its look's row is kept (with no part) to say where its mesh is. Run when
   * a look is asked for; a failure never stops the asking.
   */
  private async sweep(organizationId: string, caller: LookCaller): Promise<void> {
    try {
      for (const orphan of await this.store.orphans(organizationId, caller.token)) {
        if (orphan.status === 'generating') {
          await this.store.abandon(orphan.id, caller.token);
          continue;
        }
        if (orphan.filePath && A_LOOK_FILE.test(orphan.filePath) && !orphan.filePath.includes('..')) await this.files.deleteFile(orphan.filePath);
        await this.store.removed(orphan.id, caller.token);
      }
    } catch (error) {
      this.logger.warn(`the looks of deleted parts were not swept: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

/** Why the generator made no look, in words for the person. What the generator itself said stays in the log. */
function words(error: GeneratorError): string {
  if (error.reason === 'busy') return 'The 3D generator has too many looks waiting. Try again in a few minutes.';
  if (error.reason === 'refused') return 'The 3D generator refused the picture. Try another picture of the part.';
  if (error.reason === 'bad_answer') return 'The 3D generator answered in a way that was not understood.';
  return 'The 3D generator is not running just now. Try again in a moment.';
}
