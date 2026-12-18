// formula-registry: F-25
import type { MoldBaseReference } from '../plastic-reference';

export interface MoldBaseChoice {
  layout: { widthWise: number; lengthWise: number; runnerCoefficient: number };
  regionWidthMm: number;
  regionLengthMm: number;
  edgeBorderXMm: number;
  edgeBorderYMm: number;
  requiredWidthMm: number;
  requiredLengthMm: number;
  base: { name: string; widthMm: number; lengthMm: number };
  cavityDepthBorderMm: number;
  coreDepthBorderMm: number;
  cavityDepthBorderRowKn: number;
  coreDepthBorderRowKn: number;
}

const rowByForce = (rows: ReadonlyArray<{ maxKn: number; mm: number }>, kn: number) =>
  rows.find((r) => kn <= r.maxKn) ?? rows[rows.length - 1];
const byForce = (rows: ReadonlyArray<{ maxKn: number; mm: number }>, kn: number) =>
  rowByForce(rows, kn)?.mm;

export function selectMoldBase(input: {
  partLengthMm: number;
  partWidthMm: number;
  cavities: number;
  clampKn: number | null;
  ref: MoldBaseReference;
}): MoldBaseChoice | { missing: string[] } {
  const { ref } = input;
  const missing: string[] = [];
  const layouts = ref.layouts.filter((l) => l.cavities === input.cavities);
  if (layouts.length === 0)
    missing.push(`layoutNumCav has no layout for ${input.cavities} cavities`);
  if (!(input.clampKn != null && input.clampKn > 0))
    missing.push('the press clamp force (it picks the mold borders)');
  if (!(input.partLengthMm > 0 && input.partWidthMm > 0))
    missing.push('the part footprint (CAD bounding box)');
  if (missing.length > 0 || input.clampKn == null) return { missing };

  const edgeBorderXMm = byForce(ref.edgeBorderXByKn, input.clampKn)!;
  const edgeBorderYMm = byForce(ref.edgeBorderYByKn, input.clampKn)!;
  const sized = layouts.map((layout) => {
    const regionWidthMm =
      (layout.widthWise * input.partLengthMm +
        (layout.widthWise - 1) * ref.betweenPartsMm) *
      layout.runnerCoefficient;
    const regionLengthMm =
      layout.lengthWise * input.partWidthMm +
      (layout.lengthWise - 1) * ref.betweenPartsMm;
    const requiredWidthMm = regionWidthMm + 2 * edgeBorderXMm;
    const requiredLengthMm = regionLengthMm + 2 * edgeBorderYMm;
    const base = ref.bases.find(
      (b) =>
        (b.widthMm >= requiredWidthMm && b.lengthMm >= requiredLengthMm) ||
        (b.lengthMm >= requiredWidthMm && b.widthMm >= requiredLengthMm),
    );
    return {
      layout,
      regionWidthMm,
      regionLengthMm,
      requiredWidthMm,
      requiredLengthMm,
      base,
    };
  });
  const fitting = sized.flatMap((s) => (s.base ? [{ ...s, base: s.base }] : []));
  if (fitting.length === 0) {
    const s = sized.reduce((a, b) =>
      b.requiredWidthMm * b.requiredLengthMm < a.requiredWidthMm * a.requiredLengthMm
        ? b
        : a,
    );
    return {
      missing: [
        `no standard mold base in tblStandardMoldBaseSizes (${ref.system}) holds ${Math.round(s.requiredWidthMm)} x ${Math.round(s.requiredLengthMm)} mm: a custom base is not modelled`,
      ],
    };
  }
  const area = (s: (typeof fitting)[number]) => s.base.widthMm * s.base.lengthMm;
  const {
    layout,
    regionWidthMm,
    regionLengthMm,
    requiredWidthMm,
    requiredLengthMm,
    base,
  } = fitting.reduce((a, b) => (area(b) < area(a) ? b : a));
  const cavityDepth = rowByForce(ref.cavityDepthBorderByKn, input.clampKn)!;
  const coreDepth = rowByForce(ref.coreDepthBorderByKn, input.clampKn)!;
  return {
    layout: {
      widthWise: layout.widthWise,
      lengthWise: layout.lengthWise,
      runnerCoefficient: layout.runnerCoefficient,
    },
    regionWidthMm,
    regionLengthMm,
    edgeBorderXMm,
    edgeBorderYMm,
    requiredWidthMm,
    requiredLengthMm,
    base,
    cavityDepthBorderMm: cavityDepth.mm,
    coreDepthBorderMm: coreDepth.mm,
    cavityDepthBorderRowKn: cavityDepth.maxKn,
    coreDepthBorderRowKn: coreDepth.maxKn,
  };
}
