import type { SourceRef } from '../../../dto/cost-breakdown.dto';
import type { StockFacing } from '../../stock/stock-facing';

export interface BoundingBox {
  length: number;
  width: number;
  height: number;
}

export type StockForm =
  | 'round_bar'
  | 'hex_bar'
  | 'rectangular_bar'
  | 'square_bar'
  | 'plate'
  | 'round_tube'
  | 'billet';

export interface BlankResult {
  form: string;
  sizeLabel: string;
  billetVolMm3: number;
  utilizationPct: number | null;
  barDiameterMm?: number;
  requestedFormUnavailable?: { requested: StockForm; reason: string };
  stockAllowancePerSideMm?: number | null;
  purchasedVolMm3?: number;
  sizeSource?: string;
  endAllowanceMm?: number;
  tubeIdMm?: number;
  facing?: StockFacing;
  barDiameterRef?: SourceRef;
  endAllowanceRef?: SourceRef;
}

export function billetFallback(
  bbox: BoundingBox,
  partVolMm3: number,
  allowancePerSideMm: number | null,
): BlankResult {
  const allow = 2 * (allowancePerSideMm ?? 0);
  const vol = (bbox.length + allow) * (bbox.width + allow) * (bbox.height + allow);
  const util = vol > 0 && partVolMm3 > 0 ? (partVolMm3 / vol) * 100 : null;
  return {
    form: 'billet',
    sizeLabel: `${(bbox.length + allow).toFixed(0)}×${(bbox.width + allow).toFixed(0)}×${(bbox.height + allow).toFixed(0)} billet`,
    billetVolMm3: vol,
    utilizationPct: util !== null ? Math.min(100, util) : null,
    stockAllowancePerSideMm: allowancePerSideMm,
  };
}
