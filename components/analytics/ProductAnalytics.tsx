'use client';

import { usePathname } from 'next/navigation';
import { useEffect } from 'react';

import { productAnalytics } from '@/lib/analytics/product-analytics';
import { useAuth } from '@/lib/providers/auth-context';

export function ProductAnalytics() {
  const pathname = usePathname();
  const { user, loading } = useAuth();
  const userId = user?.id ?? null;

  useEffect(() => {
    if (loading || !productAnalytics.enabled()) return;
    if (userId) productAnalytics.identify(userId);
    else productAnalytics.reset();
  }, [userId, loading]);

  useEffect(() => {
    if (pathname && productAnalytics.enabled()) productAnalytics.pageview(pathname);
  }, [pathname]);

  return null;
}
