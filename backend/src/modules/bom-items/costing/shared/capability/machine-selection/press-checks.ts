// formula-registry: F-11
import { IM_TIEBAR_ADDEND_MM } from './physics';

export interface PressNeeds {
  clampTonnageRequired: number | null;
  clampNotDerivableReason: string | null;
  shotGppsG: number | null;
  partLengthMm: number | null;
  partWidthMm: number | null;
  estimatedToolHeightMm: number | null;
}

export interface PressCapability {
  maxTonnage: number | null;
  shotCapacityGrams: number | null;
  tieBarXMm: number | null;
  tieBarYMm: number | null;
  minMoldHeightMm: number | null;
  maxMoldHeightMm: number | null;
}

export const IM_TOOL_HEIGHT_ALLOWANCE_MM = 100;
export function estimatedToolHeightMm(largestSideMm: number): number | null {
  return largestSideMm > 0 ? largestSideMm + IM_TOOL_HEIGHT_ALLOWANCE_MM : null;
}

export const SHOT_NOT_DERIVABLE_REASON =
  'Shot size not derivable: the material has no reference melt density (migration 831).';

export interface PressChecks {
  capable: boolean;
  reasons: string[];
  clampRequiredT: number | null;
  clampUtil: number | null;
  shotRequiredG: number | null;
  shotUtil: number | null;
}

export function checkPress(cap: PressCapability, need: PressNeeds): PressChecks {
  const reasons: string[] = [];

  let clampUtil: number | null = null;
  if (need.clampTonnageRequired == null) {
    reasons.push(need.clampNotDerivableReason ?? 'Clamp force not derivable.');
  } else if (cap.maxTonnage == null || cap.maxTonnage < need.clampTonnageRequired) {
    reasons.push(
      `Clamp: need ${need.clampTonnageRequired.toFixed(0)}T, machine has ${cap.maxTonnage ?? '?'}T`,
    );
  } else {
    clampUtil = need.clampTonnageRequired / cap.maxTonnage;
  }

  let shotUtil: number | null = null;
  if (need.shotGppsG == null) {
    reasons.push(SHOT_NOT_DERIVABLE_REASON);
  } else if (cap.shotCapacityGrams == null) {
    reasons.push('Shot: the press has no shot size on file.');
  } else if (cap.shotCapacityGrams < need.shotGppsG) {
    reasons.push(
      `Shot: need ${need.shotGppsG.toFixed(0)}g, machine has ${cap.shotCapacityGrams}g`,
    );
  } else {
    shotUtil = need.shotGppsG / cap.shotCapacityGrams;
  }

  if (
    cap.tieBarXMm != null &&
    cap.tieBarYMm != null &&
    need.partLengthMm != null &&
    need.partWidthMm != null
  ) {
    const reqL = need.partLengthMm + IM_TIEBAR_ADDEND_MM;
    const reqW = need.partWidthMm + IM_TIEBAR_ADDEND_MM;
    const fitsNormal = reqL <= cap.tieBarXMm && reqW <= cap.tieBarYMm;
    const fitsRotated = reqL <= cap.tieBarYMm && reqW <= cap.tieBarXMm;
    if (!fitsNormal && !fitsRotated)
      reasons.push(
        `Tie-bar: part + runner ${reqL.toFixed(0)}×${reqW.toFixed(0)}mm exceeds machine ${cap.tieBarXMm}×${cap.tieBarYMm}mm`,
      );
  }

  if (
    need.estimatedToolHeightMm != null &&
    cap.maxMoldHeightMm != null &&
    need.estimatedToolHeightMm > cap.maxMoldHeightMm
  ) {
    reasons.push(
      `Daylight: tool ${need.estimatedToolHeightMm}mm > machine max ${cap.maxMoldHeightMm}mm`,
    );
  }

  return {
    capable: reasons.length === 0,
    reasons,
    clampRequiredT: need.clampTonnageRequired,
    clampUtil,
    shotRequiredG: need.shotGppsG,
    shotUtil,
  };
}
