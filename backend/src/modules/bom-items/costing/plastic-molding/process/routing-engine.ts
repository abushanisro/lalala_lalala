import type { RibSignals } from './rib-inserts';
import type { SideActionSignals } from '../side-action-signals';
import {
  IM_OPERATION_REGISTRY,
  IMOperationId,
  IMProcessTree,
  IMRoutedOperation,
  MoldingSubtype,
  isHygroscopicResin,
} from './process-tree';

const IM_ROUTING_VERSION = 'im_route_v3';

export interface InjectionMoldingSignals {
  materialGrade: string | null;
  projectedAreaMm2: number | null;
  partVolumeMm3: number | null;
  partMassKg: number | null;
  wallThicknessNominalMm: number | null;
  wallThicknessMinMm: number | null;
  wallThicknessMaxMm: number | null;
  ribCount: number | null;
  bossCount: number | null;
  undercutCount: number | null;
  slideBundleCount?: number | null;
  slideOrLifterBundleCount?: number | null;
  sideActionBlocks?: SideActionSignals['blocks'] | null;
  maxSlideStrokeMm?: number | null;
  maxSlideStrokeBundleId?: string | null;
  sideActionBundleIds?: { slide: string[]; lifter: string[] } | null;
  ribs?: RibSignals | null;
  insertCount: number | null;
  textFeatureCount: number | null;
  assemblyFeatureCount: number | null;
  gateType: 'edge' | 'fan' | 'sub' | 'hot_tip' | null;
  partingComplexity: number | null;
  partingLineLengthMm?: number | null;
  partingLineFeatureId?: string | null;
  unscrewingCoreCount: number | null;
  overmoldSubstrate: string | null;
}

const IM_DEFLASH_PARTING_COMPLEXITY_THRESHOLD = 0.5;

function op(id: IMOperationId, reason: string): IMRoutedOperation {
  const def = IM_OPERATION_REGISTRY[id];
  return { id, label: def.label, level: def.level, reason };
}

export interface MoldingSecondaryChecks {
  insertPullTest: boolean;
  weightCheck: boolean;
}
export const NO_SECONDARY_CHECKS: MoldingSecondaryChecks = Object.freeze({
  insertPullTest: false,
  weightCheck: false,
});

export function buildInjectionMoldingRoute(
  signals: InjectionMoldingSignals,
  moldingSubtype: MoldingSubtype = 'standard',
  checks: MoldingSecondaryChecks = NO_SECONDARY_CHECKS,
): IMProcessTree {
  const operations: IMRoutedOperation[] = [];
  const routingWarnings: string[] = [];
  const isLsr = moldingSubtype === 'lsr';

  const STUB_SUBTYPES: MoldingSubtype[] = ['overmold', 'gas_assisted', 'two_shot'];
  if (STUB_SUBTYPES.includes(moldingSubtype)) {
    const label =
      moldingSubtype === 'overmold'
        ? 'Overmolding'
        : moldingSubtype === 'gas_assisted'
          ? 'Gas-Assisted Injection Molding (GAIM)'
          : 'Two-Shot / Multi-Material Molding';
    routingWarnings.push(
      `${label} subtype set manually — automated cost calculation not yet available; ` +
        `review all process lines before quoting. CAD detection for this variant is planned for a future sprint.`,
    );
    operations.push(op('mold_setup', `${label} — mold mounting (standard baseline)`));
    operations.push(op('injection', `${label} — first shot injection`));
    operations.push(op('ejection', `${label} — ejection`));
    operations.push(op('visual_inspection', 'Baseline QC'));
    return {
      family: 'plastic_molding',
      process: 'injection_molding',
      moldingSubtype,
      operations,
      routingWarnings,
      routingVersion: IM_ROUTING_VERSION,
    };
  }

  if (isLsr) {
    operations.push(
      op(
        'lsr_compound_dosing',
        'LSR two-component A+B metering — mixing head purge before first shot',
      ),
    );
  } else if (isHygroscopicResin(signals.materialGrade)) {
    operations.push(
      op(
        'material_drying',
        `${signals.materialGrade} is hygroscopic — pre-drying required before molding`,
      ),
    );
  } else if (!signals.materialGrade) {
    routingWarnings.push(
      'Material grade not set — drying requirement cannot be evaluated (hygroscopic resins like PA66/PC require it)',
    );
  }

  operations.push(
    op(
      'mold_setup',
      isLsr
        ? 'Mold mounting + heated-mold temperature ramp to 180°C — every LSR batch'
        : 'Mold mounting, clamping, and process trial — every molding batch',
    ),
  );
  operations.push(op('injection', 'Melt injection into cavity — core molding cycle'));

  if (isLsr) {
    operations.push(
      op(
        'lsr_curing',
        `LSR thermoset cure at mold temperature ~180°C — Arrhenius cure model; ` +
          `time driven by wall thickness (replaces Menges cooling)`,
      ),
    );
  } else {
    operations.push(
      op('packing', 'Pack/hold pressure to compensate volumetric shrinkage'),
    );
    operations.push(
      op(
        'cooling',
        signals.wallThicknessNominalMm != null && signals.wallThicknessNominalMm > 0
          ? `Cooling to ejection temperature — driven by ${signals.wallThicknessNominalMm.toFixed(1)}mm nominal wall`
          : 'Cooling to ejection temperature — wall thickness not measured, default gauge assumed',
      ),
    );
  }

  operations.push(op('ejection', 'Ejector stroke and part release'));

  if (isLsr) {
    operations.push(
      op(
        'secondary_cure_oven',
        'Post-mold oven cure at 200°C for 4h — improves compression set and sealing performance (batch-amortized)',
      ),
    );
  }

  if (!isLsr && signals.gateType !== 'hot_tip' && signals.gateType !== 'sub') {
    operations.push(
      op(
        'gate_trimming',
        signals.gateType
          ? `${signals.gateType} gate leaves a vestige — trim required`
          : 'Gate type unknown — cold edge gate assumed (conservative default), trim required',
      ),
    );
    if (!signals.gateType) {
      routingWarnings.push(
        'Gate type not predicted yet — gate trimming routed by conservative default',
      );
    }
  }

  if (
    signals.partingComplexity != null &&
    signals.partingComplexity > IM_DEFLASH_PARTING_COMPLEXITY_THRESHOLD
  ) {
    operations.push(
      op(
        'deflashing',
        `Parting complexity ${signals.partingComplexity.toFixed(2)} > ${IM_DEFLASH_PARTING_COMPLEXITY_THRESHOLD} — stepped/complex shutoff line, flash removal expected`,
      ),
    );
  }

  if ((signals.undercutCount ?? 0) > 0) {
    operations.push(
      op(
        'side_action',
        `${signals.undercutCount} undercut feature(s) detected — side action (slide/lifter) required`,
      ),
    );
  } else if (signals.undercutCount === null) {
    routingWarnings.push(
      'Undercut detection not run (Phase 2 draft analysis required on STEP model) — side action requirement unknown',
    );
  }

  if ((signals.unscrewingCoreCount ?? 0) > 0) {
    operations.push(
      op(
        'core_unscrewing',
        `${signals.unscrewingCoreCount} unscrewing core(s) detected — hydraulic/servo core rotation required per shot`,
      ),
    );
    routingWarnings.push(
      'Unscrewing cores detected — mold complexity increased; verify cavity count and cycle time with toolmaker',
    );
  }

  if ((signals.insertCount ?? 0) > 0) {
    if (moldingSubtype === 'insert') {
      const ic = signals.insertCount!;
      operations.push(
        op(
          'insert_loading',
          `${ic} insert(s) — in-mold placement before shot; +${ic * 20}s cycle penalty (manual loading)`,
        ),
      );
      if (checks.insertPullTest) {
        operations.push(
          op(
            'insert_inspection',
            `Pull test / torque verification on ${ic} insert(s) per part (sampled), asked for in the Cost Guide`,
          ),
        );
      }
    } else {
      operations.push(
        op(
          'insert_installation',
          `${signals.insertCount!} insert candidate(s) detected — post-mold press/heat-stake installation`,
        ),
      );
    }
  }

  if ((signals.assemblyFeatureCount ?? 0) > 0) {
    operations.push(
      op(
        'ultrasonic_welding',
        `${signals.assemblyFeatureCount} assembly/weld feature(s) detected`,
      ),
    );
  }

  operations.push(
    op(
      'visual_inspection',
      isLsr
        ? 'LSR QC — flash, tear, incomplete fill, surface defects (LSR has zero regrind tolerance)'
        : 'Baseline molding QC — splay, sink, short shot, flash, color streaks',
    ),
  );
  operations.push(
    op(
      'dimensional_inspection',
      'Critical dimensions vs drawing — shrinkage compensation verification',
    ),
  );
  if (checks.weightCheck) {
    operations.push(
      op(
        'weight_check',
        'Shot weight monitoring — detects short shots and pack pressure drift, asked for in the Cost Guide',
      ),
    );
  }

  return {
    family: 'plastic_molding',
    process: 'injection_molding',
    moldingSubtype,
    operations,
    routingWarnings,
    routingVersion: IM_ROUTING_VERSION,
  };
}
