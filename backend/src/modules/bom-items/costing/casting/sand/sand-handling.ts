import type { SandReference } from './sand-reference';

export interface HandlingBand {
  equipment: string;
  seconds: number;
  maxKg: number;
  operators: number;
}

const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : Number(String(v ?? '').trim());
  return String(v ?? '').trim() !== '' && Number.isFinite(n) ? n : null;
};

export function handlingBands(ref: SandReference): HandlingBand[] {
  return ref
    .table('tblHandlingTimes')
    .flatMap((r) => {
      const seconds = num(r['Handling Time (s)']);
      const maxKg = num(r['Max Weight (kg)']);
      const operators = num(r['Num Operators']);
      return seconds != null && maxKg != null && operators != null
        ? [{ equipment: String(r['equipment']), seconds, maxKg, operators }]
        : [];
    })
    .sort((a, b) => a.maxKg - b.maxKg);
}

export function handlingTime(ref: SandReference, kg: number): HandlingBand | null {
  return handlingBands(ref).find((b) => kg <= b.maxKg) ?? null;
}
