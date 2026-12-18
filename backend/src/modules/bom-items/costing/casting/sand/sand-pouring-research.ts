export const COPPER_ALLOY_POURING_K: Readonly<Record<string, number>> = {
  Copper: 1.8,
  Bronze: 1.8,
  'Aluminum Bronze': 1.8,
  Brass: 1.9,
  'Silicon Brass': 1.9,
  'Manganese Bronze': 1.9,
};

export const POURS_AS: Readonly<Record<string, string>> = {
  Magnesium: 'Aluminum',
  Zinc: 'Aluminum',
  'Zinc-Aluminum': 'Aluminum',
  'Stainless Steel': 'Steel',
  'Malleable Cast Iron': 'Gray Iron',
};

const KG_PER_LB = 0.45359237;

export function copperAlloyPouringCoefficient(
  materialType: string,
  pounds: number,
): { value: number; source: string } | null {
  const k = COPPER_ALLOY_POURING_K[materialType];
  if (k == null || !(pounds > 0)) return null;
  const value = (k * Math.cbrt(pounds * KG_PER_LB)) / Math.sqrt(pounds);
  return {
    value,
    source:
      `${materialType} pours by the copper-alloy rule t = ${k} x cbrt(W kg) (Rao, Manufacturing Technology, gating design): ` +
      `${value.toFixed(4)} x sqrt(${pounds.toFixed(1)} lb) gives it at the weight poured (tblPouringCoefficients lists no copper alloy)`,
  };
}
