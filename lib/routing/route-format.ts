export function fmtMoney(
  value: number | null | undefined,
  currencySymbol: string,
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'Not set';
  return `${currencySymbol}${value.toFixed(2)}`;
}

export function fmtRate(
  value: number | null | undefined,
  currencySymbol: string,
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'Not set';
  return `${currencySymbol}${value.toFixed(2)}/hr`;
}

export function fmtMinutes(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'Not set';
  return `${value.toFixed(1)} min`;
}

export function fmtSignedMoney(
  delta: number | null | undefined,
  currencySymbol: string,
): string | null {
  if (delta === null || delta === undefined || !Number.isFinite(delta)) return null;
  const sign = delta > 0 ? '+' : delta < 0 ? '−' : '';
  return `${sign}${currencySymbol}${Math.abs(delta).toFixed(2)}`;
}

export function fmtSetups(
  setupCount: number | null | undefined,
  machines?: readonly { label: string; setups: number }[],
): string | null {
  if (
    setupCount === null ||
    setupCount === undefined ||
    !Number.isFinite(setupCount) ||
    setupCount <= 0
  )
    return null;
  const total = `${String(setupCount)} setup${setupCount === 1 ? '' : 's'}`;
  return machines && machines.length > 1
    ? `${total}: ${machines.map((m) => `${m.label} ${String(m.setups)}`).join(' + ')}`
    : total;
}

export function routeMachinesLabel(
  label: string,
  machines?: readonly { label: string; setups: number }[],
): string {
  return machines && machines.length > 1
    ? machines.map((m) => m.label).join(' + ')
    : label;
}
