import {
  injectionMoldabilityGap,
  type MoldabilityMaterial,
} from '../../../../raw-materials/material-moldability';
import { ADDITIVE, RAPID_PROTOTYPING } from '../../additive/additive-domain';
import { BAR_TUBE_PROCESS_GROUP } from '../../bar-tube/bar-tube-route';
import { isSiliconeGrade } from '../../plastic-molding/process/process-tree';
import { ROTO_BLOW_PROCESS_GROUP } from '../../roto-blow/roto-blow-route';
import { CASTING_MATERIAL_GROUP } from '../../casting/casting-reference.service';
import { INVESTMENT_PROCESS_GROUP } from '../../casting/investment/investment-reference';
import { COMPOSITES_PROCESS_GROUP } from '../../composites/composites-route';
import { FORGING_PROCESS_GROUP } from '../../forging/forging-route';
import { POWDER_METAL_PROCESS_GROUP } from '../../powder-metal/powder-metal-route';
import { ROLL_FORMING_PROCESS_GROUP } from './part-family-process-group';

export const PROCESS_OWN_MATERIAL_GROUP: Readonly<Record<string, string>> = {
  die_cast: CASTING_MATERIAL_GROUP.die_casting,
  sand_cast: CASTING_MATERIAL_GROUP.sand_casting,
  investment_cast: INVESTMENT_PROCESS_GROUP,
  forged: FORGING_PROCESS_GROUP,
  powder_metal: POWDER_METAL_PROCESS_GROUP,
  composite: COMPOSITES_PROCESS_GROUP,
  additive: ADDITIVE.materialGroup,
  bar_tube: BAR_TUBE_PROCESS_GROUP,
  roto_blow: ROTO_BLOW_PROCESS_GROUP,
  plastic_molded: 'Plastic & Rubber',
};

const PROCESS_GROUP_OWN_MATERIAL_GROUP: Readonly<Record<string, string>> = {
  [RAPID_PROTOTYPING.processGroup]: RAPID_PROTOTYPING.materialGroup,
  [ROLL_FORMING_PROCESS_GROUP]: ROLL_FORMING_PROCESS_GROUP,
};

export function ownMaterialGroup(
  family: string,
  processGroup: string | null | undefined,
): string | undefined {
  return (
    (processGroup ? PROCESS_GROUP_OWN_MATERIAL_GROUP[processGroup] : undefined) ??
    PROCESS_OWN_MATERIAL_GROUP[family]
  );
}

const RANKED_SEARCH_FAMILIES: ReadonlySet<string> = new Set(['plastic_molded']);

export interface ProcessMaterial {
  name: string;
  grade: string | null;
  materialType: string | null;
  densityKgM3: number | null;
  molding?: Omit<MoldabilityMaterial, 'grade' | 'materialType'>;
}

export interface OwnMaterial {
  name: string | null;
  grade: string | null;
  materialGroup: string | null;
  materialType: string | null;
  densityKgM3: number | null;
}

export interface PricedGrade {
  grade: string;
  note: string | null;
}

const same = (a: string | null | undefined, b: string | null | undefined) =>
  !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

export function isMaterialNamed(
  m: { name: string | null; grade: string | null },
  grade: string,
): boolean {
  return same(m.name, grade) || same(m.grade, grade);
}

export function enginePrices(family: string, m: ProcessMaterial): boolean {
  if (family !== 'plastic_molded') return true;
  return (
    !!m.molding &&
    injectionMoldabilityGap(
      { ...m.molding, grade: m.name, materialType: m.materialType },
      isSiliconeGrade(m.name),
    ) === null
  );
}

type Closeness = 'grade' | 'variant' | 'material type' | 'nearest density' | 'unplaced';

function isVariantOf(
  m: { name: string | null; grade: string | null },
  name: string,
): boolean {
  const base = name.trim().toLowerCase();
  return [m.name, m.grade].some(
    (x) =>
      !!x && x.toLowerCase().startsWith(base) && /^[\s,(]/.test(x.slice(base.length)),
  );
}

function qualifies(
  m: { name: string | null; grade: string | null },
  name: string,
): boolean {
  const grade = name
    .trim()
    .toLowerCase()
    .replace(/^generic\s+/, '');
  return [m.name, m.grade].some((x) => {
    const base = x
      ?.trim()
      .toLowerCase()
      .replace(/^generic\s+/, '');
    return (
      !!base &&
      grade.startsWith(base) &&
      /^\s*\([^()]*\)\s*$/.test(grade.slice(base.length))
    );
  });
}

function sharedMaterialType(own: readonly OwnMaterial[]): string | null {
  const first = own[0]?.materialType ?? null;
  return first && own.every((o) => same(o.materialType, first)) ? first : null;
}

function medianDensity(densities: readonly (number | null)[]): number | null {
  const known = densities.filter((d): d is number => d != null).sort((a, b) => a - b);
  return known.length > 0 ? known[Math.floor((known.length - 1) / 2)] : null;
}

export function closestProcessMaterial(
  own: readonly OwnMaterial[],
  materials: readonly ProcessMaterial[],
): { material: ProcessMaterial; by: Closeness } | null {
  if (materials.length === 0) return null;
  const names = own.flatMap((o) => [o.name, o.grade]).filter((n): n is string => !!n);
  const type = sharedMaterialType(own);
  const kind = (m: ProcessMaterial) =>
    names.some((n) => isMaterialNamed(m, n))
      ? 0
      : names.some((n) => isVariantOf(m, n) || qualifies(m, n))
        ? 1
        : same(m.materialType, type)
          ? 2
          : 3;
  const distance = (m: ProcessMaterial, to: number | null) =>
    to != null && m.densityKgM3 != null ? Math.abs(m.densityKgM3 - to) : Infinity;
  const closestTo = (to: number | null) =>
    materials.reduce((b, m) => {
      const closer =
        kind(m) - kind(b) ||
        (distance(m, to) === distance(b, to) ? 0 : distance(m, to) - distance(b, to)) ||
        m.name.localeCompare(b.name);
      return closer < 0 ? m : b;
    });
  const density = medianDensity(own.map((o) => o.densityKgM3));
  const best = closestTo(density);
  if (kind(best) === 0) return { material: best, by: 'grade' };
  if (kind(best) === 1) return { material: best, by: 'variant' };
  if (kind(best) === 2) return { material: best, by: 'material type' };
  if (Number.isFinite(distance(best, density)))
    return { material: best, by: 'nearest density' };
  return {
    material: closestTo(medianDensity(materials.map((m) => m.densityKgM3))),
    by: 'unplaced',
  };
}

const kgM3 = (d: number) => `${Math.round(d)} kg/m³`;

function substituteNote(
  grade: string,
  processLabel: string,
  group: string,
  own: readonly OwnMaterial[],
  closest: { material: ProcessMaterial; by: Closeness },
): string {
  const { material, by } = closest;
  const choose = `Choose a ${processLabel} material in Material Grade to price another.`;
  if (by === 'unplaced') {
    const unknown =
      own.length === 0
        ? `No material on file matches "${grade}", so its material type and density are unknown`
        : `Nothing on file relates "${grade}" to a ${processLabel} material by name, material type or density`;
    const density =
      material.densityKgM3 != null ? ` (${kgM3(material.densityKgM3)})` : '';
    return `${unknown}: priced as "${material.name}", the ${processLabel} material of median density${density}, whose weight is the least off on average. ${choose}`;
  }
  const type = sharedMaterialType(own);
  const densities = own.map((o) => o.densityKgM3).filter((d): d is number => d != null);
  const [lo, hi] = [Math.min(...densities), Math.max(...densities)];
  const span =
    densities.length === 0
      ? 'density unknown'
      : lo === hi
        ? kgM3(lo)
        : `${Math.round(lo)} to ${kgM3(hi)}`;
  const what =
    own.length > 1
      ? `"${grade}" fits ${own.length} materials on file equally well (${type ? `${type}, ` : ''}${span})${by === 'grade' ? '' : `, none of them a ${processLabel} material`}`
      : own[0]?.materialGroup === group
        ? `"${grade}" is "${own[0].name ?? own[0].grade ?? ''}" on file, which ${processLabel} cannot price`
        : `"${grade}" is not a ${processLabel} material`;
  const base = own
    .flatMap((o) => [o.name, o.grade])
    .find((n) => !!n && isVariantOf(material, n));
  const why =
    by === 'grade'
      ? own.length > 1
        ? 'one of them'
        : 'the same grade'
      : by === 'variant'
        ? base
          ? `a variant of "${base}"`
          : `the same alloy: "${grade}" is "${material.name}" with a qualifier`
        : by === 'material type'
          ? `the same material type, ${material.materialType ?? ''}`
          : 'nearest density';
  return `${what}: priced as "${material.name}", its closest ${processLabel} material (${why}). ${choose}`;
}

export function pricedGradeFor(input: {
  family: string;
  processGroup?: string | null;
  processLabel: string;
  grade: string;
  own: readonly OwnMaterial[];
  materials: readonly ProcessMaterial[];
}): PricedGrade {
  const { family, processLabel, grade, own, materials } = input;
  const group = ownMaterialGroup(family, input.processGroup);
  if (!group || materials.some((m) => isMaterialNamed(m, grade)))
    return { grade, note: null };
  const placed = own.length === 1 ? own[0] : null;
  const placedRow =
    placed?.materialGroup === group
      ? materials.find(
          (m) =>
            isMaterialNamed(m, placed.name ?? '') ||
            isMaterialNamed(m, placed.grade ?? ''),
        )
      : undefined;
  if (
    placed?.materialGroup === group &&
    (!placedRow || enginePrices(family, placedRow))
  ) {
    return {
      grade: RANKED_SEARCH_FAMILIES.has(family)
        ? grade
        : (placed.name ?? placed.grade ?? grade),
      note: null,
    };
  }
  const closest = closestProcessMaterial(
    own,
    materials.filter((m) => enginePrices(family, m)),
  );
  if (!closest) return { grade, note: null };
  return {
    grade: closest.material.name,
    note: substituteNote(grade, processLabel, group, own, closest),
  };
}
