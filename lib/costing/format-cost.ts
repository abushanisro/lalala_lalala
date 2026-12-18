export function formatPerPartCost(value: number): string {
  if (value === 0) return '0.00';
  if (Math.abs(value) >= 0.01) return value.toFixed(4);
  return value.toLocaleString('en-US', {
    maximumSignificantDigits: 2,
    useGrouping: false,
  });
}
