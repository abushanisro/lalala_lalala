export interface HpdcMachine {
  id: string;
  name: string;
  machineRatePerHr: number | null;
  labourRatePerHr: number | null;
  operators: number | null;
  setupTimeHr: number | null;
  clampingForceKn: number | null;
  tieBarHorMm: number | null;
  tieBarVertMm: number | null;
  maxMoldHeightMm: number | null;
  dryCycleTimeS: number | null;
  moldEfficiency?: number | null;
  preferred?: boolean;
}

export function preferredFirst<T extends { m: HpdcMachine }>(
  priced: readonly T[],
  usePreferredMachines: boolean,
): { pool: T[]; narrowed: boolean } {
  const preferred = usePreferredMachines
    ? priced.filter((p) => p.m.preferred === true)
    : [];
  const narrowed = preferred.length > 0 && preferred.length < priced.length;
  return { pool: narrowed ? preferred : [...priced], narrowed };
}

export interface MachineCheck {
  machine: HpdcMachine;
  capable: boolean;
  reasons: string[];
}

export function selectHpdcMachines(input: {
  machines: readonly HpdcMachine[];
  requiredKn: number | null;
  footprintMm: [number, number];
  layout?: { lengthWise: number; widthWise: number };
}): { checks: MachineCheck[]; capable: HpdcMachine[] } {
  const [pa, pb] = input.footprintMm;
  const lw = input.layout?.lengthWise ?? 1;
  const ww = input.layout?.widthWise ?? 1;
  const arrangements: Array<[number, number]> = [
    [lw * pa, ww * pb],
    [lw * pb, ww * pa],
  ];
  const what = lw * ww === 1 ? 'part' : `${lw}×${ww} cavity layout`;
  const checks = input.machines.map((m) => {
    const reasons: string[] = [];
    if (input.requiredKn != null) {
      if (m.clampingForceKn == null) reasons.push('no clamping force on file');
      else if (m.clampingForceKn < input.requiredKn)
        reasons.push(
          `clamp ${m.clampingForceKn} kN < required ${input.requiredKn.toFixed(1)} kN`,
        );
    }
    if (m.tieBarHorMm == null || m.tieBarVertMm == null)
      reasons.push('no tie-bar spacing on file');
    else {
      const h = m.tieBarHorMm,
        v = m.tieBarVertMm;
      const fits = arrangements.some(([a, b]) => (a < h && b < v) || (b < h && a < v));
      if (!fits) {
        const [a, b] = arrangements[0]!;
        reasons.push(
          `${what} ${a.toFixed(0)}×${b.toFixed(0)} mm does not fit tie bars ${h}×${v} mm`,
        );
      }
    }
    if (m.machineRatePerHr == null) reasons.push('no machine hour rate on file');
    if (m.labourRatePerHr == null || m.operators == null)
      reasons.push('no labour rate or crew on file');
    return { machine: m, capable: reasons.length === 0, reasons };
  });
  const capable = checks
    .filter((c) => c.capable)
    .map((c) => c.machine)
    .sort((x, y) => crewedHourlyRate(x) - crewedHourlyRate(y));
  return { checks, capable };
}

export function crewedHourlyRate(m: HpdcMachine): number {
  return (
    (m.machineRatePerHr ?? Infinity) +
    (m.labourRatePerHr ?? Infinity) * (m.operators ?? Infinity)
  );
}
