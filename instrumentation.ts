import type { Instrumentation } from 'next';

export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { getPostHogServer } = await import('./lib/posthog-server');
    getPostHogServer();
  }
}

// Next.js calls this when a Server Component, Route Handler, or Server Action throws.
export const onRequestError: Instrumentation.onRequestError = async (
  error,
  request,
  context,
) => {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;

  try {
    const { getPostHogServer } = await import('./lib/posthog-server');
    const posthog = getPostHogServer();
    if (!posthog) return;

    // Link the error to the browser's PostHog person when its cookie is present.
    let distinctId: string | undefined;
    const cookieHeader = request.headers.cookie;
    const cookies = Array.isArray(cookieHeader)
      ? cookieHeader.join('; ')
      : (cookieHeader ?? '');
    const match = /ph_phc_[^=]+_posthog=([^;]+)/.exec(cookies);
    if (match?.[1]) {
      try {
        const parsed = JSON.parse(decodeURIComponent(match[1])) as {
          distinct_id?: string;
        };
        distinctId = parsed.distinct_id;
      } catch {
        // Ignore malformed PostHog cookie
      }
    }

    await posthog.captureExceptionImmediate(error, {
      ...(distinctId ? { distinctId } : {}),
      properties: {
        path: request.path,
        method: request.method,
        router_kind: context.routerKind,
        route_path: context.routePath,
        route_type: context.routeType,
      },
    });
  } catch {
    // Error reporting must never break the app's own request handling.
  }
};
