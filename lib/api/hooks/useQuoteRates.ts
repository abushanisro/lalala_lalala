import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { QuoteRates } from '@/lib/costing/ex-works-quote';

import { apiClient } from '../client';
import { useAuthEnabledWith } from './useAuthEnabled';

/** The rates your organization quotes with at one factory, and where they come from (backend FactoryQuoteRates). */
export interface FactoryQuoteRates {
  /** The Digital Factory location. */
  location: string;
  rates: QuoteRates;
  /** Your organization's own rates for this factory, or the default for it. */
  source: 'organization' | 'default';
  /** The default for this factory, shown next to your organization's own rates. */
  defaultRates: QuoteRates;
  /** Email of the member who set your organization's rates; null while the default applies. */
  setBy: string | null;
  reason: string | null;
  updatedAt: string;
}

const quoteRatesKey = (location: string | undefined) => ['quote-rates', location] as const;

/**
 * Your organization's ex-works quote rates for one factory: GET /quote-rates?location=. `rates` is null when the factory has no
 * rates on file (then there is no quote, never a guessed percentage).
 */
export function useFactoryQuoteRates(location: string | undefined) {
  const query = useQuery({
    queryKey: quoteRatesKey(location),
    queryFn: () => apiClient.get<FactoryQuoteRates[]>(`/quote-rates?location=${encodeURIComponent(location ?? '')}`),
    enabled: useAuthEnabledWith(!!location),
    staleTime: 5 * 60 * 1000, // changed only by an admin's edit, which invalidates it
  });
  return { ...query, rates: query.data ? query.data[0] ?? null : undefined };
}

/**
 * Sets your organization's own rates for one factory (a reason is required; the replaced rates are kept as history server-side),
 * or returns the factory to the default. Organization admins only. The stored cost table lays the quote over the applied cost,
 * so it is read again too.
 */
export function useSetFactoryQuoteRates() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ location, rates, reason }: { location: string; rates: QuoteRates; reason: string }) =>
      apiClient.put<FactoryQuoteRates>(`/quote-rates/${encodeURIComponent(location)}`, { ...rates, reason }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['quote-rates'] });
      void queryClient.invalidateQueries({ queryKey: ['bom-items'] });
    },
  });
}

export function useClearFactoryQuoteRates() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ location }: { location: string }) => apiClient.delete<FactoryQuoteRates>(`/quote-rates/${encodeURIComponent(location)}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['quote-rates'] });
      void queryClient.invalidateQueries({ queryKey: ['bom-items'] });
    },
  });
}
