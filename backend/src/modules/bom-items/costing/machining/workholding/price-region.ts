// The regions a price table of bought workholding items is kept for, by the costing location's name. Pure.

/** A location with no rows of its own reads the USA's. */
export function priceRegion(location: string | null | undefined): 'USA' | 'India' {
  return /^\s*(india|in)\s*$/i.test(location ?? '') ? 'India' : 'USA';
}
