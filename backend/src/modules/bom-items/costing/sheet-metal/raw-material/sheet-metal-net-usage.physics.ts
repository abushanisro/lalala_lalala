export function resolveNetUsagePhysics(
  inputValues: Record<string, any>,
): Record<string, any> {
  const areaMm2 = Number(inputValues['Flat Pattern Area'] ?? 0);
  const thicknessMm = Number(inputValues['Thickness'] ?? 0);
  const densityKgM3 = Number(inputValues['Material Density'] ?? 0);

  const volumeMm3 = areaMm2 * thicknessMm;
  const netUsageKg = (volumeMm3 / 1e9) * densityKgM3;

  return {
    Volume: Math.round(volumeMm3 * 100) / 100,
    'Net Usage': Math.round(netUsageKg * 1000000) / 1000000,
  };
}
