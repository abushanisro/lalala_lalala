export function priceRegion(location: string | null | undefined): 'USA' | 'India' {
  return /^\s*(india|in)\s*$/i.test(location ?? '') ? 'India' : 'USA';
}
