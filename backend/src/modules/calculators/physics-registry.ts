import {
  computeTapPhysics,
  TAP_UNLOAD_SEC,
} from '../bom-items/costing/shared/core/default-rates.constants';

const num = (v: any): number => (typeof v === 'number' ? v : parseFloat(v)) || 0;

function missingRateWarnings(
  inputValues: Record<string, any>,
  keys: string[],
  costLabels: Record<string, string>,
): string[] {
  const warnings: string[] = [];
  for (const key of keys) {
    if (inputValues[key] == null) {
      warnings.push(
        `No "${key}" provided — ${costLabels[key]} computed as $0, not a real rate.`,
      );
    }
  }
  return warnings;
}

function tapping(inputValues: Record<string, any>): Record<string, any> {
  const diameterMm = num(inputValues['Tap Diameter']);
  const length = num(inputValues['Length']);
  const cuttingSpeed = num(inputValues['Cutting Speed']);
  const feedPerRev = num(inputValues['Feed per Rev']);
  const noOfUses = num(inputValues['No of Uses']) || 1;
  const mhrPerHour = num(inputValues['MHR per Hour']);
  const lhrPerHour = num(inputValues['LHR per Hour']);
  const ole = num(inputValues['OLE']) || 100;
  const setupPct = num(inputValues['Setup Percentage']);
  const toolCost = num(inputValues['Tool Cost']);
  const toolLife = num(inputValues['Tool Life']);
  const _warnings = missingRateWarnings(inputValues, ['MHR per Hour', 'LHR per Hour'], {
    'MHR per Hour': 'Machine Cost',
    'LHR per Hour': 'Labour Cost',
  });

  const physics = computeTapPhysics(
    diameterMm,
    noOfUses,
    feedPerRev,
    length,
    cuttingSpeed,
  );

  const totalTime =
    physics.toolChangeSec + TAP_UNLOAD_SEC + noOfUses * physics.perHoleSec;
  const toolCostPerPart = toolLife > 0 ? toolCost / toolLife : 0;
  const machineCost = (mhrPerHour * totalTime) / 3600;
  const labourCost = (lhrPerHour * totalTime) / (3600 * (ole / 100));
  const processCost = machineCost + labourCost;
  const setupCost = processCost * (setupPct / 100);
  const totalProcessCost = processCost + setupCost + toolCostPerPart;

  return {
    'Spindle RPM': physics.rpm,
    'Machining Time Min': physics.machiningTimeSec / 60,
    'Machining Time': physics.machiningTimeSec,
    'Approach Time': physics.approachSec,
    'Retract Time': physics.retractSec,
    'Tool Change Time': physics.toolChangeSec,
    'Unload Time': TAP_UNLOAD_SEC,
    'Time per Use': physics.perHoleSec,
    'Total Time': totalTime,
    'Tool Cost per Part': toolCostPerPart,
    'Machine Cost': machineCost,
    'Labour Cost': labourCost,
    'Process Cost': processCost,
    'Setup Cost': setupCost,
    'Total Process Cost': totalProcessCost,
    ...(_warnings.length > 0 ? { _warnings } : {}),
  };
}

function deburring(inputValues: Record<string, any>): Record<string, any> {
  const edgeMm = inputValues['Burr Edge Length'];
  const secPerMm = inputValues['Deburr Time Per mm'];
  const mhrPerHour = num(inputValues['MHR per Hour']);
  const lhrPerHour = num(inputValues['LHR per Hour']);
  const ole = num(inputValues['OLE']) || 100;
  const _warnings = missingRateWarnings(inputValues, ['MHR per Hour', 'LHR per Hour'], {
    'MHR per Hour': 'Machine Cost',
    'LHR per Hour': 'Labour Cost',
  });
  if (
    !(typeof edgeMm === 'number' && edgeMm > 0) ||
    !(typeof secPerMm === 'number' && secPerMm > 0)
  ) {
    return {
      _warnings: [
        ..._warnings,
        'Burr Edge Length and Deburr Time Per mm are both required',
      ],
    };
  }

  const totalTime = edgeMm * secPerMm;
  const machineCost = (mhrPerHour * totalTime) / 3600;
  const labourCost = (lhrPerHour * totalTime) / (3600 * (ole / 100));
  const processCost = machineCost + labourCost;
  const setupCost = 0;
  return {
    'Total Time': totalTime,
    'Machine Cost': machineCost,
    'Labour Cost': labourCost,
    'Process Cost': processCost,
    'Setup Cost': setupCost,
    'Total Process Cost': processCost + setupCost,
    ...(_warnings.length > 0 ? { _warnings } : {}),
  };
}

export const PHYSICS_REGISTRY: Record<
  string,
  (inputValues: Record<string, any>) => Record<string, any>
> = {
  tapping,
  deburring,
};
