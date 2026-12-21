import { apiClient } from '@/lib/api/client';

export type Vec3 = [number, number, number];

export interface CrossWlf {
  n: number;
  tauPa: number;
  d1PaS: number;
  d2K: number;
  a1: number;
  a2K: number;
}

export interface FillSimulationRequest {
  gateMm?: Vec3;
  gateRadiusMm?: number;
  fillTimeS?: number;
  meltTempC?: number;
  rheology?: CrossWlf;
  flowLengthRatio?: number;
  pullAxis?: 'x' | 'y' | 'z';
  maxInjectionPressureMpa?: number;
}

export interface FillSimulationInputs {
  materialGrade: string | null;
  pricedGrade: string | null;
  referenceMaterial: string | null;
  meltTempC: number | null;
  moldTempC: number | null;
  injectionPressureMaxMpa: number | null;
  flowLengthRatio: number | null;
  availablePressureMpa: { cold: number | null; hot: number | null };
  notes: string[];
}

export interface FillMesh {
  nodesMm: Vec3[];
  triangles: Vec3[];
  thicknessMm: (number | null)[];
  faceId: number[];
  centreMm: Vec3;
}

export interface FillMeshReport {
  trianglesTotal: number;
  trianglesInMesh: number;
  detachedPieces: number;
  detachedVolumePct: number;
  longestEdgeMm: number;
  targetEdgeMm: number;
  resolutionLimited: boolean;
  cadVolumeMm3: number;
  meshVolumeMm3: number;
  volumeRatio: number | null;
  pullDirection: Vec3 | null;
  issues: { code: string; message: string; triangles: number[] }[];
  canSimulate: boolean;
}

export interface FillIssue {
  code: string;
  severity: 'error' | 'warning' | 'info';
  message: string;
}

export interface FillSummary {
  fillTimeS: number;
  flowRateMm3S: number;
  volumeMm3: number;
  switchoverPressureMpa: number;
  wallShearStressPeakMpa: number;
  wallShearRatePeakPerS: number;
  frontSpeedMedianMmS: number;
  unfilledVolumePct: number;
  weldLineLengthMm: number;
  airTraps: number;
  ventedEndPoints: number;
  clampForceT: number | null;
}

export interface FillRun {
  inputs: {
    gateMm: Vec3;
    fillTimeS: number;
    meltTempC: number | null;
    flowRateMm3S: number;
    switchover: number;
    viscosity:
      | { model: 'cross_wlf' }
      | {
          model: 'flow_length_estimate';
          effectiveViscosityPaS: number;
          flowLengthRatio: number;
          pressureMpa: number;
        };
    pull: { vector: Vec3; source: 'given' | 'automatic' } | null;
  };
  fillTimeS: (number | null)[];
  pressureMpa: (number | null)[];
  frontSpeedMmS: (number | null)[];
  wallShearStressMpa: (number | null)[];
  wallShearRatePerS: (number | null)[];
  velocityMmS: Vec3[];
  weldLines: { fromMm: Vec3; toMm: Vec3; timeS: number; meetingAngleDeg: number }[];
  endOfFill: { atMm: Vec3; timeS: number; ventedEdge: boolean }[];
  curve: { timeS: number[]; inletPressureMpa: number[]; filledFraction: number[] };
  assumptions: string[];
  summary: FillSummary;
  issues: FillIssue[];
}

export interface FillSimulationResponse {
  version: string;
  mesh: FillMesh;
  report: FillMeshReport;
  simulation: FillRun | null;
}

export const fillSimulationApi = {
  inputs(bomItemId: string): Promise<FillSimulationInputs> {
    return apiClient.get<FillSimulationInputs>(
      `/bom-items/${encodeURIComponent(bomItemId)}/fill-simulation-inputs`,
    );
  },
  run(bomItemId: string, body: FillSimulationRequest): Promise<FillSimulationResponse> {
    return apiClient.post<FillSimulationResponse>(
      `/bom-items/${encodeURIComponent(bomItemId)}/fill-simulations`,
      body,
      { timeout: 250_000, retry: false },
    );
  },
};
