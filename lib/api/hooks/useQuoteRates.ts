import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { QuoteRates } from '@/lib/costing/ex-works-quote';

import { apiClient } from '../client';
import { useAuthEnabledWith } from './useAuthEnabled';

export interface FactoryQuoteRates {
  location: string;
  rates: QuoteRates;
  source: 'organization' | 'default';
  defaultRates: QuoteRates;
  setBy: string | null;
  reason: string | null;
  updatedAt: string;
}

const quoteRatesKey = (location: string | undefined) =>
  ['quote-rates', location] as const;

export function useFactoryQuoteRates(location: string | undefined) {
  const query = useQuery({
    queryKey: quoteRatesKey(location),
    queryFn: () =>
      apiClient.get<FactoryQuoteRates[]>(
        `/quote-rates?location=${encodeURIComponent(location ?? '')}`,
      ),
    enabled: useAuthEnabledWith(!!location),
    staleTime: 5 * 60 * 1000,
  });
  return { ...query, rates: query.data ? (query.data[0] ?? null) : undefined };
}

export function useSetFactoryQuoteRates() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      location,
      rates,
      reason,
    }: {
      location: string;
      rates: QuoteRates;
      reason: string;
    }) =>
      apiClient.put<FactoryQuoteRates>(`/quote-rates/${encodeURIComponent(location)}`, {
        ...rates,
        reason,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['quote-rates'] });
      void queryClient.invalidateQueries({ queryKey: ['bom-items'] });
    },
  });
}

export function useClearFactoryQuoteRates() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ location }: { location: string }) =>
      apiClient.delete<FactoryQuoteRates>(`/quote-rates/${encodeURIComponent(location)}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['quote-rates'] });
      void queryClient.invalidateQueries({ queryKey: ['bom-items'] });
    },
  });
}
