export const INGEST_PATH = '/ingest';

export const DEFAULT_INGEST_HOST = 'https://eu.i.posthog.com';

const CLOUD_UI_HOSTS: Record<string, string> = {
  'https://eu.i.posthog.com': 'https://eu.posthog.com',
  'https://us.i.posthog.com': 'https://us.posthog.com',
};

interface AnalyticsEnv {
  NEXT_PUBLIC_POSTHOG_KEY?: string | undefined;
  NEXT_PUBLIC_POSTHOG_HOST?: string | undefined;
}

export function analyticsKeyOf(env: AnalyticsEnv): string | null {
  const key = env.NEXT_PUBLIC_POSTHOG_KEY?.trim();
  if (!key) return null;
  return key;
}

export function ingestHostOf(env: AnalyticsEnv): string {
  const host = env.NEXT_PUBLIC_POSTHOG_HOST?.trim().replace(/\/+$/, '');
  if (!host) return DEFAULT_INGEST_HOST;
  const url = new URL(host);
  if (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname))
    throw new Error('NEXT_PUBLIC_POSTHOG_HOST must be an https URL');
  return url.origin;
}

export function uiHostOf(ingestHost: string): string | null {
  return CLOUD_UI_HOSTS[ingestHost] ?? null;
}

export function ingestRewrites(env: AnalyticsEnv) {
  if (!analyticsKeyOf(env)) return [];
  return [
    {
      source: `${INGEST_PATH}/:path*`,
      destination: `${ingestHostOf(env)}/:path*`,
    },
  ];
}
