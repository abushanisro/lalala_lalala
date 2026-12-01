import { apiClient } from './client';

// The backend's CAD upload API (backend/src/modules/cad-uploads). The result's report follows
// cad-engine/contract/assembly.schema.json, but the API camel-cases every key, so `quantity_total` arrives as `quantityTotal`.
export type CadUploadStatus = 'queued' | 'running' | 'analysed' | 'materializing' | 'done' | 'failed';

export interface AssemblyNode {
  definition: string;
  name: string;
  kind: 'part' | 'assembly' | 'empty_assembly';
  quantity: number;
  file: string;
  children: AssemblyNode[];
}

export interface AssemblyReport {
  status: 'complete' | 'partial';
  inputs: { file: string; status: 'ok' | 'unreadable'; inside: string | null }[];
  assembly: AssemblyNode[];
  /** Each distinct part, measured once: its bounding box in mm and its volume in mm³ when the engine could measure it. */
  parts: { id: string; name: string; quantityTotal: number; volumeMm3?: number | null; boundingBox?: { length: number; width: number; height: number } | null }[];
  problems: { part: string; code: string }[];
}

/** A file converted to STEP on the way in (backend cad-uploads/cad-upload-runner.ts ConvertedFile). */
export interface ConvertedFile {
  path: string;
  from: 'parasolid';
  /** The system that wrote the file, as its header says; empty when it does not say. */
  writtenBy: string;
  faces: number | null;
  /** The largest tolerance of the solid built, and of the source file itself (mm). */
  maxToleranceMm: number | null;
  sourceToleranceMm: number | null;
  filletsApproximated: number;
}

/** A drawing the pack held beside its models: the part it is kept with, or why it is with none. */
export interface CadUploadDrawing {
  /** Where it lies in the pack. */
  path: string;
  sizeBytes: number | null;
  /** Kept with a part: as its 2D file once the parts exist (`bomItemId`), until then with the upload that waits for its approval. */
  attached: boolean;
  /** The name of the part or assembly it was paired with, and the rule that paired them. */
  pairedWith: string | null;
  pairedBy: 'same_name' | 'name_words' | 'only_model' | null;
  bomItemId: string | null;
  /** Why it is with no part. */
  reason: string | null;
}

export interface CadUpload {
  id: string;
  bomId: string;
  fileName: string;
  status: CadUploadStatus;
  attempts: number;
  errorCode: string | null;
  errorDetail: string | null;
  createdItemIds: string[];
  /** `items` once done: each created BOM item and the part it is (`definition`; null for an assembly). */
  result: {
    report: AssemblyReport; skipped: { path: string; reason: string }[]; items?: { id: string; definition: string | null }[];
    /** Parts created without a 3D model of their own, as their own STEP was too large to keep: each named, with why. */
    withoutModel?: { definition: string; name: string; reason: string }[];
    /** Files that were not STEP and were converted to it (a Parasolid file): each with what the engine says of the solid built. */
    converted?: ConvertedFile[];
  } | null;
  /** The drawings the pack held beside its models; absent from a server older than they are. */
  drawings?: CadUploadDrawing[];
  /** Read before it is put in a BOM: analysed, then held at `analysed` until approved (startHeld / approve). */
  held?: boolean;
  approvedAt?: string | null;
  /** True when these exact bytes were already uploaded to this BOM and the existing upload is returned. */
  duplicate?: boolean;
}

export const cadUploadsApi = {
  /** Stores the file and queues it; the answer is quick, the work happens in the background. */
  start(bomId: string, file: File): Promise<CadUpload> {
    const form = new FormData();
    form.append('file', file);
    form.append('bomId', bomId);
    // Not shorter than the server's real time for a 100 MB body.
    return apiClient.uploadFiles<CadUpload>('/cad-uploads', form, { timeout: 180_000 });
  },
  /**
   * Stores the file and has it read with no BOM yet: its parts, tree, quantities and sizes are in `result.report` once its status is
   * `analysed`, and nothing is created until `approve` puts it in a BOM. The same file dropped again is the same upload.
   */
  startHeld(file: File): Promise<CadUpload> {
    const form = new FormData();
    form.append('file', file);
    form.append('held', 'true');
    return apiClient.uploadFiles<CadUpload>('/cad-uploads', form, { timeout: 180_000 });
  },
  /** Puts a held upload in a BOM: its items are created from what its reading stored, with no second analysis. */
  approve(id: string, bomId: string): Promise<CadUpload> {
    return apiClient.post<CadUpload>(`/cad-uploads/${id}/approvals`, { bomId });
  },
  get(id: string): Promise<CadUpload> {
    return apiClient.get<CadUpload>(`/cad-uploads/${id}`);
  },
};
