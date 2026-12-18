import { CONFIGURED_START } from '@/lib/intake/start-in';

const FALLBACK_FACTORY = 'India';

export function defaultFactoryOf(configured: string): string {
  const named = configured.trim();
  return named === '' || named.toLowerCase() === 'ask' ? FALLBACK_FACTORY : named;
}

export const DEFAULT_FACTORY = defaultFactoryOf(CONFIGURED_START.location);
