import type {
  QueryRawMaterialsParams,
  RawMaterial,
} from '@/lib/api/hooks/useRawMaterials';
import { materialLabel } from '@/lib/features/display-format';

export const PROCESS_MATERIALS = '__process__';

export function initialMaterialGroup(processGroup: string | null | undefined): string {
  return processGroup ? PROCESS_MATERIALS : '';
}

export function materialPickerQuery(o: {
  processGroup: string | null | undefined;
  group: string;
  materialClass?: string;
  search?: string;
}): QueryRawMaterialsParams {
  const processMaterials = o.group === PROCESS_MATERIALS && !!o.processGroup;
  return {
    limit: 1000,
    ...(processMaterials && o.processGroup ? { processGroup: o.processGroup } : {}),
    ...(o.group && o.group !== PROCESS_MATERIALS ? { materialGroup: o.group } : {}),
    ...(o.materialClass ? { materialClass: o.materialClass } : {}),
    ...(o.search ? { search: o.search } : {}),
  };
}

export function currentMaterialIn(
  items: readonly RawMaterial[],
  current: string | null | undefined,
): RawMaterial | undefined {
  const want = (current ?? '').trim().toLowerCase();
  if (!want) return undefined;
  const same = (v: string | null | undefined) => (v ?? '').trim().toLowerCase() === want;
  return (
    items.find((m) => same(materialLabel(m.material, m.materialGrade))) ??
    items.find((m) => same(m.materialGrade)) ??
    items.find((m) => same(m.material))
  );
}

export interface CatalogPriceDisplay {
  code: string;
  symbol: string;
  fromUsd: number;
}

export function catalogPricePerKg(
  usd: number | null | undefined,
  display: CatalogPriceDisplay | null | undefined,
): string | null {
  if (usd == null || !Number.isFinite(usd)) return null;
  const shown =
    display && display.fromUsd > 0 ? display : { code: 'USD', symbol: '$', fromUsd: 1 };
  const value = usd * shown.fromUsd;
  const digits = Math.abs(value) >= 100 ? 0 : 2;
  return `${shown.symbol}${value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}
