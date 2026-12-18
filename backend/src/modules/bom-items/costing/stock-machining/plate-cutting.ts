import { PLATE_OUTLINE_MISSING } from '../stock/plate-outline';
import {
  isDropoffStock,
  PLATE_CUT_PROCESSES,
  plateCutStock,
  roughingReference,
  type DropoffStockResult,
  type PlateCutProcess,
} from '../stock/plate-roughing';

import type { StockMachiningChoice } from './stock-machining-cost.service';
import type { ProcessLineCost } from '../../dto/cost-breakdown.dto';

export interface PlateCutRequest {
  process: PlateCutProcess;
  thicknessMm: number;
  cutLengthMm: number;
  pierceCount: number;
  blank: { lengthMm: number; widthMm: number };
}

export interface PlateCutPrice {
  process: PlateCutProcess;
  lines: ProcessLineCost[];
  cost: number | null;
  machineClass: string | null;
  machineName: string | null;
  unavailable: string | null;
  warnings: string[];
}

export function plateCutStocks(choice: StockMachiningChoice): {
  byProcess: Partial<Record<PlateCutProcess, DropoffStockResult>>;
  reason: string | null;
} {
  const option = choice.selection.saw.chosen;
  if (!option || (option.form !== 'plate' && option.form !== 'billet'))
    return { byProcess: {}, reason: 'the stock is not plate' };
  if (!choice.outline) return { byProcess: {}, reason: PLATE_OUTLINE_MISSING };
  const { reference, missing } = roughingReference(choice.ref);
  if (!reference)
    return {
      byProcess: {},
      reason: `the staged Stock Machining data lacks ${missing.join(', ')}`,
    };
  return {
    byProcess: Object.fromEntries(
      PLATE_CUT_PROCESSES.map((process) => [
        process,
        plateCutStock({
          option,
          part: choice.part,
          outline: choice.outline!,
          stock: choice.stock,
          reference,
          process,
        }),
      ]),
    ),
    reason: null,
  };
}

export function plateCutRequests(choice: StockMachiningChoice): PlateCutRequest[] {
  const thicknessMm = choice.selection.saw.chosen?.aMm ?? 0;
  return Object.values(plateCutStocks(choice).byProcess)
    .filter(isDropoffStock)
    .map((d) => ({
      process: d.process!,
      thicknessMm,
      cutLengthMm: d.cut.lengthMm,
      pierceCount: d.cut.pierces,
      blank: d.piece.rect,
    }));
}
