// The intake's steps as calls to the app's existing endpoints. Nothing here is intake-only on the server: a part made by the box
// is a part like any other.
import { aiSubject, aiSubjectHeaders } from "@/lib/ai/subject";
import { spendingAi } from "@/lib/ai/usage-events";
import { aiUsageApi } from "@/lib/api/ai-usage";
import { bomApi } from "@/lib/api/bom";
import { cadUploadsApi } from "@/lib/api/cad-uploads";
import { apiClient } from "@/lib/api/client";
import { createBOMItem } from "@/lib/api/hooks/useBOMItems";
import { projectsApi } from "@/lib/api/projects";

import type { IntakeApi } from "./run";

export const intakeApi: IntakeApi = {
  createProject: (name, description) => projectsApi.create({ name, ...(description ? { description } : {}) }),
  createBom: async (projectId, name) => {
    const bom = await bomApi.create({ name, projectId });
    // What the chat has spent on AI so far (reading the drawing, its questions) was spent on this BOM: said the moment it exists, so
    // the BOM and its project show it. The build does not wait for it, and goes on if it cannot be said.
    const { chatId } = aiSubject();
    if (chatId) void aiUsageApi.linkChat(chatId, bom.id).catch(() => undefined);
    return bom;
  },
  createItem: item => createBOMItem({ ...item, itemType: "child_part", unit: "pcs" }),
  uploadFiles: (itemId, files) => {
    const form = new FormData();
    if (files.file2d) form.append("file2d", files.file2d);
    if (files.file3d) form.append("file3d", files.file3d);
    return apiClient.uploadFiles(`/bom-items/${itemId}/files`, form);
  },
  keepDrawingReading: (itemId, reading) => apiClient.put(`/bom-items/${itemId}/drawing-reading`, reading, { retry: false }),
  // A dense drawing takes the reader up to three minutes; the part is then measured again with what was read.
  readMachining: itemId => spendingAi(apiClient.post<{ features: number; questions: number }>(`/drawing-readings/parts/${itemId}/machining`, undefined, { timeout: 300_000, retry: false, headers: aiSubjectHeaders() })),
  setProcessGroup: (itemId, processGroup) => apiClient.patch(`/bom-items/${itemId}/scenario-overrides`, { processGroup }),
  // The run ends with the part's CAM programs (a large machined part's take a minute or two): waited for, so the cost uses them.
  analyse: itemId => apiClient.post(`/bom-items/${itemId}/analysis-runs`, {}, { timeout: 300_000, retry: false }),
  applyScenario: (itemId, request) => apiClient.post(`/bom-items/${itemId}/scenario-applications`, request, { timeout: 240_000, retry: false }),
  importCad: (bomId, file) => cadUploadsApi.start(bomId, file),
  cadUpload: uploadId => cadUploadsApi.get(uploadId),
  approveCad: (uploadId, bomId) => cadUploadsApi.approve(uploadId, bomId),
  recalculateBom: bomId => apiClient.post(`/boms/${bomId}/cost-recalculations`, {}, { timeout: 240_000, retry: false }),
  setProjectVolume: (projectId, annualVolume) => projectsApi.update(projectId, { estimatedAnnualVolume: annualVolume }),
};
