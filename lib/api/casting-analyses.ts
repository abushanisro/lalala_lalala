import { apiClient } from "./client";

export type CastingAnalysisStatus =
  | "queued"
  | "running"
  | "succeeded"
  | "partial"
  | "failed";

export type DrawDirection = "auto" | "x" | "y" | "z";
export type DrawAxis = Exclude<DrawDirection, "auto">;

export interface CastingAnalysisSummary {
  id: string;
  bomItemId: string;
  status: CastingAnalysisStatus;
  drawDirection: DrawDirection;
  workerVersion: string;
  schemaVersion: number;
  attempts: number;
  errorCode: string | null;
  errorDetail: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface CastingAnalysisDetail extends CastingAnalysisSummary {
  result: unknown;
}

export interface CastingMeshUrl {
  name: string;
  url: string;
  expiresInSeconds: number;
}

export type DfmSeverity = "Critical" | "Major" | "Minor";

export interface DfmFinding {
  rule: string;
  title: string;
  severity: DfmSeverity;
  measured: number;
  threshold: number;
  comparison: "<" | ">";
  unit: string | null;
  note: string | null;
  featureIds: string[];
  faces: number[];
}

export interface SandDfmView {
  status: "ok" | "no_analysis" | "unavailable";
  result: {
    rulesetVersion: string;
    materialType: string | null;
    findings: DfmFinding[];
    passed: string[];
    notEvaluated: Array<{ rule: string; reason: string }>;
  } | null;
  reasons: string[];
}

export interface CastingDrawDirection {
  axis: DrawAxis | null;
  declaredAxis: DrawAxis | null;
  reason: string | null;
  setBy: string | null;
  setAt: string | null;
  status: "in_force" | "pending" | "needs_confirmation" | null;
  notice: string | null;
}

export const drawDirectionApi = {
  get(bomItemId: string): Promise<CastingDrawDirection> {
    return apiClient.get<CastingDrawDirection>(
      `/bom-items/${encodeURIComponent(bomItemId)}/draw-direction`,
    );
  },
  set(
    bomItemId: string,
    body: { axis: DrawAxis; reason: string },
  ): Promise<{ drawDirection: CastingDrawDirection; analysis: CastingAnalysisSummary }> {
    return apiClient.put(
      `/bom-items/${encodeURIComponent(bomItemId)}/draw-direction`,
      body,
    );
  },
  clear(bomItemId: string): Promise<void> {
    return apiClient.delete(`/bom-items/${encodeURIComponent(bomItemId)}/draw-direction`);
  },
};

export const castingAnalysesApi = {
  list(bomItemId: string): Promise<CastingAnalysisSummary[]> {
    return apiClient.get<CastingAnalysisSummary[]>(
      `/casting-analyses?bomItemId=${encodeURIComponent(bomItemId)}`,
    );
  },
  request(bomItemId: string): Promise<CastingAnalysisSummary> {
    return apiClient.post<CastingAnalysisSummary>("/casting-analyses", { bomItemId });
  },
  get(id: string): Promise<CastingAnalysisDetail> {
    return apiClient.get<CastingAnalysisDetail>(
      `/casting-analyses/${encodeURIComponent(id)}`,
    );
  },
  meshUrl(id: string, name: string): Promise<CastingMeshUrl> {
    return apiClient.get<CastingMeshUrl>(
      `/casting-analyses/${encodeURIComponent(id)}/meshes?name=${encodeURIComponent(name)}`,
    );
  },
  sandDfm(bomItemId: string): Promise<SandDfmView> {
    return apiClient.get<SandDfmView>(
      `/bom-items/${encodeURIComponent(bomItemId)}/sand-dfm`,
    );
  },
};
