import { formatCycleSec } from '@/lib/costing/format-cycle';

export function fmt(n: number | undefined | null, d = 1): string {
  if (n == null || isNaN(n)) return 'Not set';
  return n.toLocaleString('en-IN', {
    maximumFractionDigits: d,
    minimumFractionDigits: d,
  });
}

export function materialLabel(material: string, materialGrade?: string | null): string {
  if (!materialGrade) return material;
  const g = materialGrade.toLowerCase();
  const m = material.toLowerCase();
  if (g.includes(m) || m.includes(g)) return materialGrade;
  return `${material} ${materialGrade}`;
}

export function splitMaterialDisplay(
  material: string,
  materialGrade?: string | null,
): { material: string; grade: string | null } {
  if (materialGrade) return { material, grade: materialGrade };
  const commaIdx = material.indexOf(',');
  if (commaIdx > 0) {
    return {
      material: material.slice(0, commaIdx).trim(),
      grade: material.slice(commaIdx + 1).trim() || null,
    };
  }
  const dashMatch = /^(.+?)\s+-\s+(.+)$/.exec(material);
  if (dashMatch) {
    return { material: dashMatch[1]!.trim(), grade: dashMatch[2]!.trim() || null };
  }
  return { material, grade: null };
}

export function fmtInt(n: number | undefined | null): string {
  if (n == null || isNaN(n)) return 'Not set';
  return n.toLocaleString('en-IN');
}

export function formatCell(v: unknown): string {
  if (v === null || v === undefined || v === '') return 'Not set';
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')
    return String(v);
  return JSON.stringify(v);
}

export const NO_COST_FEATURE = 'No Cost Feature';

export function machineDisplayLabel(proc: {
  machineName?: string | null;
  mhrId?: string | null;
  processRoute?: string | null;
}): string {
  if (proc.processRoute === NO_COST_FEATURE) return 'Not costed · No Cost Feature';
  if (proc.machineName) return proc.machineName;
  if (proc.mhrId) return 'Machine name unavailable';
  return 'Manual rate, not linked to a machine';
}

export function familyLabel(f: string): string {
  const m: Record<string, string> = {
    sheet_metal: 'Sheet Metal',
    milled: 'Milled',
    turned: 'Turned',
    mill_turn: 'Mill-Turn',
    plastic_molded: 'Injection Moulded',
    casting: 'Casting',
    forging: 'Forging',
    extrusion: 'Extrusion',
    weldment: 'Weldment',
    additive: 'Additive',
  };
  if (!f) return 'Not set';
  return m[f] ?? f.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

export function partProcessBadge(
  cls: { family: string; confidence?: number | null } | null | undefined,
  processGroup: string | null | undefined,
): { label: string; confidence: number | null; title: string } | null {
  const cad = cls
    ? `${familyLabel(cls.family)}${cls.confidence != null ? ` (${String(Math.round(cls.confidence * 100))}%)` : ''}`
    : null;
  if (processGroup)
    return {
      label: processGroup,
      confidence: null,
      title: cad
        ? `Chosen process. The CAD reads the geometry as ${cad}.`
        : 'Chosen process.',
    };
  if (!cls) return null;
  return {
    label: `${familyLabel(cls.family)}${cls.confidence != null ? ` · ${String(Math.round(cls.confidence * 100))}%` : ''}`,
    confidence: cls.confidence ?? null,
    title: 'CAD classification',
  };
}

export function confidenceCls(c: number): string {
  if (c >= 0.85) return 'text-emerald-700 bg-emerald-50 border-emerald-200';
  if (c >= 0.65) return 'text-amber-700 bg-amber-50 border-amber-200';
  return 'text-red-700 bg-red-50 border-red-200';
}

export function formatEstCycleTime(sec: number | null, allocated = false): string {
  if (sec == null || !Number.isFinite(sec)) return 'unavailable';
  return allocated ? `≈${formatCycleSec(sec)}` : formatCycleSec(sec);
}

export const money = (n: number, symbol: string) =>
  `${n < 0 ? '-' : '+'}${symbol}${Math.abs(n).toFixed(Math.abs(n) < 0.1 ? 3 : 2)}`;
