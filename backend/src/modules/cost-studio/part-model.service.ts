import { Injectable } from '@nestjs/common';

import { BOMItemsService } from '../bom-items/bom-items.service';
import { AnalysisRunService } from '../bom-items/services/analysis-run.service';
import { BomItemReanalysisService } from '../bom-items/services/bom-item-reanalysis.service';
import { PartModelFileService } from '../bom-items/services/part-model-file.service';
import { DrawingSolidsService } from '../drawing-readings/drawing-solids.service';

import type { ModelRecipe } from './model-recipe';

export interface ModelCaller { userId: string; organizationId: string; token: string }

/** The files a part's 3D model is kept in: what the browser shows, and the STEP the analysis reads. */
export interface ModelFiles { file3dPath: string | null; fileStepPath: string | null }

/** What was built: its measured size, and what had to be assumed or could not be built as asked. */
export interface RebuiltModel {
  sizeMm: { length: number; width: number; height: number };
  /** Every radius, crown and angle that was assumed, as nothing of it was measured. */
  assumptions: string[];
  /** What could not be built as asked. */
  notes: string[];
  /** Holes of the recipe the body has no room for: they are not in the model, so not in its cost. */
  holesLeftOut: number;
}

/**
 * A part's 3D model as the chat beside the part changes it: the model is built again from its recipe by the CAD engine (the same
 * builder the New page uses for a drawing), stored the way an uploaded file is, and the part is analysed from it. Putting earlier
 * files back is the same without the build: the files are still in the store, since storing a model never removes one.
 */
@Injectable()
export class PartModelService {
  constructor(
    private readonly bomItems: BOMItemsService,
    private readonly files: PartModelFileService,
    private readonly solids: DrawingSolidsService,
    private readonly reanalysis: BomItemReanalysisService,
    private readonly analyses: AnalysisRunService,
  ) {}

  /** Builds the recipe's solid, makes it the part's model, and analyses the part from it. */
  async rebuild(bomItemId: string, recipe: ModelRecipe, caller: ModelCaller): Promise<RebuiltModel> {
    const item = await this.bomItems.findOne(bomItemId, caller.userId, caller.token);
    // The model's file is named after the part number, as on the New page; a part with none is named by its name.
    const name = item.partNumber?.trim() ? item.partNumber : item.name;
    const solid = await this.solids.build({ shape: recipe.shape, holes: recipe.holes, name, form: recipe.form, ...(recipe.sketch ? { sketch: recipe.sketch } : {}) });
    const step = Buffer.from(solid.stepBase64, 'base64');
    const projectId = await this.bomItems.getProjectIdForBOM(item.bomId, caller.token);
    const stored = await this.files.store(
      { fieldname: 'file3d', originalname: solid.fileName, encoding: '7bit', mimetype: 'application/octet-stream', size: step.length, buffer: step },
      caller.userId, projectId, bomItemId,
    );
    await this.use(bomItemId, { file3dPath: stored.file3dPath, fileStepPath: stored.fileStepPath ?? null }, caller);
    const { length, width, height } = solid.boundingBox;
    return { sizeMm: { length, width, height }, assumptions: solid.form?.assumptions ?? [], notes: solid.form?.notes ?? [], holesLeftOut: solid.holesLeftOut };
  }

  /** Makes the given files the part's model and analyses the part from them. */
  async use(bomItemId: string, files: ModelFiles, caller: ModelCaller): Promise<void> {
    await this.bomItems.update(
      bomItemId, { ...(files.file3dPath ? { file3dPath: files.file3dPath } : {}), ...(files.fileStepPath ? { fileStepPath: files.fileStepPath } : {}) },
      caller.userId, caller.token,
    );
    await this.analyse(bomItemId, caller);
  }

  /**
   * Analyses the part again: its features are those of the model it has now, read for the process it is made by now; then whatever
   * else that process needs (a casting analysis) is made current. Run after the model or the process changed, before the Apply.
   */
  async analyse(bomItemId: string, caller: ModelCaller): Promise<void> {
    await this.reanalysis.reanalyze(bomItemId, caller.userId, caller.token);
    await this.analyses.ensureCurrent({ bomItemId, userId: caller.userId, organizationId: caller.organizationId, token: caller.token });
  }
}
