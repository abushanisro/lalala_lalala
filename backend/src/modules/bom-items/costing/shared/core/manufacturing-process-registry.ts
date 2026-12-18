import type { ManufacturingProcessEngine } from './manufacturing-process.types';
import {
  LaserCuttingEngine,
  Co2LaserCuttingEngine,
  ThreeDLaserCuttingEngine,
} from '../../sheet-metal/process/laser-cutting-engine';
import { TurretPunchEngine } from '../../sheet-metal/process/turret-punch-engine';
import { WaterjetEngine } from '../../sheet-metal/process/waterjet-engine';
import { OxyfuelCuttingEngine } from '../../sheet-metal/process/oxyfuel-cutting-engine';
import { ShearingEngine } from '../../sheet-metal/process/shearing-engine';
import { CutToLengthEngine } from '../../sheet-metal/process/cut-to-length-engine';
import { LaserPunchEngine } from '../../sheet-metal/process/laser-punch-engine';
import { PlasmaCuttingEngine } from '../../sheet-metal/process/plasma-cutting-engine';
import { PlasmaPunchEngine } from '../../sheet-metal/process/plasma-punch-engine';
import { RouterEngine } from '../../sheet-metal/process/router-engine';
import { PressStrokeEngine } from '../../sheet-metal/process/press-stroke-engine';
import { RollBendingEngine } from '../../sheet-metal/process/roll-bending-engine';
import { PressBrakeEngine } from '../../sheet-metal/process/press-brake-engine';
import { DeburringEngine } from '../../sheet-metal/operation/deburring-engine';
import { TappingEngine } from '../../sheet-metal/operation/tapping-engine';
import { HoleExtrusionEngine } from '../../sheet-metal/operation/hole-extrusion-engine';
import { CounterboringEngine } from '../../sheet-metal/operation/counterboring-engine';
import { CountersinkingEngine } from '../../sheet-metal/operation/countersinking-engine';
import { ReamingEngine } from '../../sheet-metal/operation/reaming-engine';
import { PemInsertionEngine } from '../../sheet-metal/operation/pem-insertion-engine';
import { MillingEngine } from '../../machining/process/milling-registry-engine';
import { TurningEngine } from '../../machining/process/turning-registry-engine';
import { InjectionMoldingEngine } from '../../plastic-molding/process/injection-molding-registry-engine';
import { InspectionRegistryEngine } from '../process/inspection-registry-engine';
import { SurfaceTreatmentEngine } from '../process/surface-treatment-registry-engine';

export const MANUFACTURING_PROCESS_REGISTRY: ManufacturingProcessEngine<
  any,
  any,
  any,
  any
>[] = [
  new LaserCuttingEngine(),
  new Co2LaserCuttingEngine(),
  new ThreeDLaserCuttingEngine(),
  new TurretPunchEngine(),
  new WaterjetEngine(),
  new OxyfuelCuttingEngine(),
  new ShearingEngine(),
  new CutToLengthEngine(),
  new LaserPunchEngine(),
  new PlasmaCuttingEngine(),
  new PlasmaPunchEngine(),
  new RouterEngine(),
  new PressStrokeEngine('standard_press', 'Standard Press'),
  new PressStrokeEngine('tandem_press', 'Tandem Press'),
  new PressStrokeEngine('progressive_die_press', 'Progressive Die'),
  new RollBendingEngine('roll_bending_2', '2 Roll Bending'),
  new RollBendingEngine('roll_bending_3', '3 Roll Bending'),
  new RollBendingEngine('roll_bending_4', '4 Roll Bending'),
  new PressBrakeEngine(),
  new DeburringEngine(),
  new TappingEngine(),
  new HoleExtrusionEngine(),
  new CounterboringEngine(),
  new CountersinkingEngine(),
  new ReamingEngine(),
  new PemInsertionEngine(),
  new MillingEngine('3_axis_mill'),
  new MillingEngine('4_axis_mill'),
  new MillingEngine('5_axis_mill'),
  new TurningEngine('2_axis_lathe'),
  new TurningEngine('3_axis_lathe'),
  new TurningEngine('2_axis_bar_feed_lathe_with_sub_spindle'),
  new TurningEngine('3_axis_bar_feed_lathe_with_sub_spindle'),
  new TurningEngine('simultaneous_turning'),
  new InjectionMoldingEngine(),
  new InspectionRegistryEngine(),
  new SurfaceTreatmentEngine(),
];

export function getEnginesForFamily(
  processFamily: string,
): ManufacturingProcessEngine<any, any, any, any>[] {
  return MANUFACTURING_PROCESS_REGISTRY.filter((e) => e.processFamily === processFamily);
}

export const ROUTE_ID_FOR_CLASS: Record<string, string> = {
  fiber_laser: 'sm-laser',
  co2_laser: 'sm-co2-laser',
  laser_3d: 'sm-laser-3d',
  turret_punch: 'sm-turret',
  waterjet: 'sm-waterjet',
  router_2axis: 'sm-router',
  oxyfuel_cut: 'sm-oxyfuel',
  shear: 'sm-shear',
  cut_to_length: 'sm-cut-to-length',
  laser_punch: 'sm-laser-punch',
  plasma_cut: 'sm-plasma',
  plasma_punch: 'sm-plasma-punch',
  standard_press: 'sm-standard-press',
  tandem_press: 'sm-tandem-press',
  progressive_die_press: 'sm-progressive-die',
  roll_bending_2: 'sm-roll-bending-2',
  roll_bending_3: 'sm-roll-bending-3',
  roll_bending_4: 'sm-roll-bending-4',
};
export const ROUTE_LABEL_FOR_CLASS: Record<string, string> = {
  fiber_laser: 'Fiber Laser + Press Brake',
  co2_laser: 'CO2 Laser + Press Brake',
  laser_3d: '3D Laser + Press Brake',
  turret_punch: 'Turret Punch + Press Brake',
  waterjet: 'Waterjet + Press Brake',
  router_2axis: '2-Axis Router + Press Brake',
  oxyfuel_cut: 'OxyFuel Cut + Press Brake',
  shear: 'Shearing + Press Brake',
  cut_to_length: 'Cut To Length Line + Press Brake',
  laser_punch: 'Laser Punch + Press Brake',
  plasma_cut: 'Plasma Cut + Press Brake',
  plasma_punch: 'Plasma Punch + Press Brake',
  standard_press: 'Standard Press',
  tandem_press: 'Tandem Press',
  progressive_die_press: 'Progressive die',
  roll_bending_2: '2 Roll Bending',
  roll_bending_3: '3 Roll Bending',
  roll_bending_4: '4 Roll Bending',
};

export function getCuttingRouteIds(): string[] {
  return getEnginesForFamily('sheet_metal_cutting').map(
    (e) => ROUTE_ID_FOR_CLASS[e.machineClass] ?? e.machineClass,
  );
}

export function getMachiningRouteIds(): string[] {
  return [...getEnginesForFamily('milling'), ...getEnginesForFamily('turning')].map(
    (e) => e.machineClass as string,
  );
}

export function getFormingRouteIds(): string[] {
  return getEnginesForFamily('sheet_metal_forming').map(
    (e) => ROUTE_ID_FOR_CLASS[e.machineClass] ?? e.machineClass,
  );
}

export function getProcessLabelForClass(): Record<string, string> {
  const map: Record<string, string> = {};
  for (const engine of MANUFACTURING_PROCESS_REGISTRY) {
    if (engine.processLabel) map[engine.machineClass] = engine.processLabel;
  }
  return map;
}

export function getRouteCoreProcessClasses(): ReadonlySet<string> {
  return new Set<string>([
    ...getEnginesForFamily('sheet_metal_cutting').map((e) => e.machineClass as string),
    ...getEnginesForFamily('sheet_metal_forming').map((e) => e.machineClass as string),
    'press_brake',
  ]);
}

export function getFormingProcessClasses(): ReadonlySet<string> {
  return new Set<string>(
    getEnginesForFamily('sheet_metal_forming').map((e) => e.machineClass as string),
  );
}
