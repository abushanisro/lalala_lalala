import { Injectable } from '@nestjs/common';

import { fileNameOf, needsRequest, previewStateOf, type PreviewStatus } from './model-preview';
import { ModelPreviewRunner } from './model-preview.runner';
import { ModelPreviewStore } from './model-preview.store';
import { BOMItemsService } from '../bom-items/bom-items.service';
import { FileStorageService } from '../bom-items/services/file-storage.service';
import { SIGNED_URL_TTL_SEC, getReusableSignedUrl, rememberSignedUrl } from '../bom-items/services/signed-url-cache';

/** What a viewer needs to show a part's 3D model: where things stand, and the links once there is something to draw. */
export interface ModelPreview {
  status: PreviewStatus;
  /** The mesh to draw (a link good for an hour). */
  modelUrl?: string;
  /** The mesh's file name, as the person named the model. */
  fileName?: string;
  /** A picture of the model, shown while the mesh downloads. */
  posterUrl?: string;
  /** Why the model could not be prepared (failed). */
  message?: string;
  /** The file holds no 3D shape at all (a specification listed in an assembly as a name only): nothing to try again; add its 2D document. */
  noShape?: boolean;
}

/** What a list shows of one part's 3D model. */
export interface ModelView {
  id: string;
  file3dPath: string | null;
  fileStepPath: string | null;
  thumbnailUrl: string | null;
}

export interface PreviewCaller {
  userId: string;
  token: string;
}

@Injectable()
export class ModelPreviewsService {
  constructor(
    private readonly bomItems: BOMItemsService,
    private readonly files: FileStorageService,
    private readonly store: ModelPreviewStore,
    private readonly runner: ModelPreviewRunner,
  ) {}

  /**
   * The preview of the part's model, for the person asking. The part is read as that person first (row-level security decides
   * whether they may see it); only then is the preview of its file looked up. Asking is also what moves a waiting model to the
   * front of the queue, and what starts one that was never queued (a model stored a moment ago, an older mesh with no poster).
   * `retry`: the person asked for another try of a model that could not be prepared.
   */
  async of(bomItemId: string, caller: PreviewCaller, retry = false): Promise<ModelPreview> {
    const { file3dPath, organizationId } = await this.bomItems.findShownModel(bomItemId, caller.token);
    return this.ofFile(file3dPath, organizationId, caller.userId, retry);
  }

  /**
   * The preview of one stored model file, prepared by the same queue as a part's own model: a solid built from a part's drawing is
   * shown from it while an engineer reviews it, before it is the part's model (drawing-models.service.ts). Only for a file the caller
   * was already allowed to see: its part read as them first.
   */
  async ofFile(file3dPath: string | null | undefined, organizationId: string | null, userId: string, retry = false): Promise<ModelPreview> {
    if (!file3dPath) return { status: 'none' };

    let row = await this.store.find(file3dPath);
    if (retry || needsRequest(row, Date.now())) {
      const requested = await this.store.request(file3dPath, organizationId, retry);
      // a row only moves a runner when it is waiting: a failure left as it is needs none
      if (requested?.status === 'queued') this.runner.wake();
      row = requested ?? row;
    }

    const state = previewStateOf(file3dPath, row);
    if (state.status !== 'ready' || !state.meshPath) {
      return { status: state.status, ...(state.message ? { message: state.message } : {}), ...(state.noShape ? { noShape: true } : {}) };
    }
    const [modelUrl, posterUrl] = await Promise.all([
      this.link(userId, state.meshPath),
      // a poster that cannot be linked is left out: the model is what matters
      state.posterPath ? this.link(userId, state.posterPath).catch(() => undefined) : undefined,
    ]);
    return { status: 'ready', modelUrl, fileName: fileNameOf(state.meshPath), ...(posterUrl ? { posterUrl } : {}) };
  }

  /**
   * What a list shows of the models of these parts, as they stand now: the rows whose model was being prepared take their mesh and
   * their picture from this, a few rows at a time, instead of the whole list being read again. Read as the person asking.
   */
  views(bomItemIds: string[], caller: PreviewCaller): Promise<ModelView[]> {
    return this.bomItems.findModelViews(bomItemIds, caller.token);
  }

  /**
   * A download link, the same one again while it has plenty of life left, so the browser's cache answers a repeat view instead of
   * downloading the file again (signed-url-cache.ts). Keyed by user: a link only goes back to someone whose access was checked.
   */
  private async link(userId: string, path: string): Promise<string> {
    const cacheKey = `${userId}:${path}`;
    const reused = getReusableSignedUrl(cacheKey);
    if (reused) return reused;
    const url = await this.files.getSignedUrl(path, SIGNED_URL_TTL_SEC);
    rememberSignedUrl(cacheKey, url, SIGNED_URL_TTL_SEC);
    return url;
  }
}
