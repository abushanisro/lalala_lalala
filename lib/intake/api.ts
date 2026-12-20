import { aiSubject, aiSubjectHeaders } from '@/lib/ai/subject';
import { spendingAi } from '@/lib/ai/usage-events';
import type { AnalysisRunResult, AnalysisStatus } from '@/lib/analysis/analysis-status';
import { aiUsageApi } from '@/lib/api/ai-usage';
import { bomApi } from '@/lib/api/bom';
import { cadUploadsApi } from '@/lib/api/cad-uploads';
import { apiClient } from '@/lib/api/client';
import {
  drawingReadingsApi,
  type DrawingHole,
  type DrawingShape,
  type DrawingTolerance,
} from '@/lib/api/drawing-readings';
import {
  BOM_ITEMS_PAGE_MAX,
  createBOMItem,
  type BOMItem,
} from '@/lib/api/hooks/useBOMItems';
import { projectsApi } from '@/lib/api/projects';

import type { EarlierPart } from './plan';
import type { IntakeApi, Made } from './run';

const FOLLOW_MS = 3000;

export async function analysed(
  itemId: string,
  wait: (ms: number) => Promise<void> = (ms) =>
    new Promise((resolve) => {
      setTimeout(resolve, ms);
    }),
): Promise<{ status: AnalysisStatus }> {
  let { status } = await apiClient.post<AnalysisRunResult>(
    `/bom-items/${itemId}/analysis-runs?wait=false`,
    {},
    { retry: false },
  );
  while (status.running) {
    await wait(FOLLOW_MS);
    status = await apiClient.get<AnalysisStatus>(`/bom-items/${itemId}/analysis-status`);
  }
  return { status };
}

export const intakeApi: IntakeApi = {
  createProject: (name, description) =>
    projectsApi.create({ name, ...(description ? { description } : {}) }),
  createBom: async (projectId, name) => {
    const bom = await bomApi.create({ name, projectId });
    const { chatId } = aiSubject();
    if (chatId) void aiUsageApi.linkChat(chatId, bom.id).catch(() => undefined);
    return bom;
  },
  createItem: (item) => createBOMItem({ ...item, itemType: 'child_part', unit: 'pcs' }),
  uploadFiles: (itemId, files) => {
    const form = new FormData();
    if (files.file2d) form.append('file2d', files.file2d);
    if (files.file3d) form.append('file3d', files.file3d);
    if (files.fileDxf) form.append('fileDxf', files.fileDxf);
    return apiClient.uploadFiles(`/bom-items/${itemId}/files`, form);
  },
  keepDrawingReading: (itemId, reading) =>
    apiClient.put(`/bom-items/${itemId}/drawing-reading`, reading, { retry: false }),
  readMachining: (itemId) =>
    spendingAi(
      apiClient.post<{ features: number; questions: number }>(
        `/drawing-readings/parts/${itemId}/machining`,
        undefined,
        { timeout: 300_000, retry: false, headers: aiSubjectHeaders() },
      ),
    ),
  readSheetMetal: (itemId) => drawingReadingsApi.readSheetMetal(itemId),
  setProcessGroup: (itemId, processGroup) =>
    apiClient.patch(`/bom-items/${itemId}/scenario-overrides`, { processGroup }),
  keepScenario: (itemId, scenario) =>
    apiClient.put(`/bom-items/${itemId}/scenario`, scenario, { retry: false }),
  analyse: (itemId) => analysed(itemId),
  applyScenario: (itemId, request) =>
    apiClient.post(`/bom-items/${itemId}/scenario-applications`, request, {
      timeout: 240_000,
      retry: false,
    }),
  importCad: (bomId, file) => cadUploadsApi.start(bomId, file),
  cadUpload: (uploadId) => cadUploadsApi.get(uploadId),
  approveCad: (uploadId, bomId) => cadUploadsApi.approve(uploadId, bomId),
  readItem: async (itemId) => {
    const item = await apiClient.get<BOMItem>(`/bom-items/${itemId}`);
    const overrides = item.scenarioOverrides ?? {};
    const text = (value: unknown): string | null =>
      typeof value === 'string' && value.trim() !== '' ? value : null;
    const count = (value: unknown): number | null =>
      typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
    const modelled = Boolean(item.file3dPath ?? item.fileStepPath);
    const view =
      !modelled && item.file2dPath
        ? ((
            await apiClient
              .get<{
                reading: {
                  shape: DrawingShape | null;
                  holes: DrawingHole[];
                  tolerances: DrawingTolerance[];
                  generalTolerance: string | null;
                  unsure: string[];
                  material: string | null;
                } | null;
              }>(`/bom-items/${itemId}/drawing-reading`)
              .catch(() => null)
          )?.reading ?? null)
        : null;
    return {
      ...(!modelled && item.file2dPath
        ? {
            drawingOnly: {
              shape: view?.shape ?? null,
              holes: view?.holes ?? [],
              tolerances: view?.tolerances ?? [],
              generalTolerance: view?.generalTolerance ?? null,
              unsure: view?.unsure ?? [],
              material: view?.material ?? null,
            },
          }
        : {}),
      name: item.name,
      grade: text(item.materialGrade),
      processGroup: text(overrides.processGroup),
      location: text(overrides.location),
      costRegion: text(overrides.costRegion),
      annualVolume: count(item.annualVolume),
      productionLifeYears: count(overrides.productionLifeYears),
      batchSize: count(overrides.batchSize),
      hasFile: Boolean(item.file3dPath ?? item.fileStepPath ?? item.file2dPath),
    };
  },
  recalculateBom: (bomId) =>
    apiClient.post(
      `/boms/${bomId}/cost-recalculations`,
      {},
      { timeout: 240_000, retry: false },
    ),
  setProjectVolume: (projectId, annualVolume) =>
    projectsApi.update(projectId, { estimatedAnnualVolume: annualVolume }),
};

export async function madeStillThere(made: Made | undefined): Promise<Made | undefined> {
  if (!made) return undefined;
  try {
    await apiClient.get(`/boms/${encodeURIComponent(made.bomId)}`);
    return made;
  } catch (error) {
    if ((error as { statusCode?: unknown } | null)?.statusCode === 404) return undefined;
    throw error;
  }
}

export async function earlierPartsOf(bomId: string): Promise<EarlierPart[]> {
  const { items } = await apiClient.get<{ items: BOMItem[] }>(
    `/bom-items?bomId=${encodeURIComponent(bomId)}&limit=${BOM_ITEMS_PAGE_MAX}`,
  );
  const text = (value: unknown): string | null =>
    typeof value === 'string' && value.trim() !== '' ? value : null;
  const count = (value: unknown): number | null =>
    typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
  return items.map((item) => {
    const overrides = item.scenarioOverrides ?? {};
    return {
      itemId: item.id,
      name: item.name,
      partNumber: item.partNumber ?? '',
      has3d: text(item.file3dPath) !== null,
      has2d: text(item.file2dPath) !== null,
      grade: text(item.materialGrade),
      processGroup: text(overrides.processGroup),
      location: text(overrides.location),
      annualVolume: count(item.annualVolume),
      productionLifeYears: count(overrides.productionLifeYears),
    };
  });
}
