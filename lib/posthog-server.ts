import { PostHog } from 'posthog-node';

let posthogServer: PostHog | null = null;
let hasWarnedMissingToken = false;

// Returns null (and warns outside production) when no token is configured, so a missing key never breaks the server.
export function getPostHogServer(): PostHog | null {
  if (posthogServer) return posthogServer;

  const token = process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN?.trim();
  if (!token) {
    if (!hasWarnedMissingToken && process.env.NODE_ENV !== 'production') {
      hasWarnedMissingToken = true;
      console.warn(
        'NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN variable required by PostHog is missing or un-configured, this causes events to be silently missed. This error stops appearing once NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN is configured',
      );
    }
    return null;
  }

  const host = process.env.NEXT_PUBLIC_POSTHOG_HOST?.trim();
  posthogServer = new PostHog(token, {
    ...(host ? { host } : {}),
    flushAt: 1,
    flushInterval: 0,
    requestTimeout: 2000,
    fetchRetryCount: 0,
    // Uncaught exceptions and unhandled promise rejections, on the Node.js runtime only
    enableExceptionAutocapture: process.env.NEXT_RUNTIME === 'nodejs',
  });
  return posthogServer;
}
