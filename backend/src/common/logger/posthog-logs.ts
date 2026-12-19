import { PostHog } from 'posthog-node';

// PostHog Logs for the backend, through posthog-node's native logs API (OTLP records, no
// extra OpenTelemetry packages, so it cannot disturb the OpenTelemetry stack in telemetry/).
//
// This is a dedicated logger: only lines written with `postHogLog` are exported. The app's
// existing loggers (Nest Logger, winston, console) are not attached to it. To export more,
// call `postHogLog.<level>(...)` next to the line you want to see in PostHog Logs.
//
// Records are queued in memory and sent in the background; nothing here waits on PostHog.
// Call `shutdownPostHogLogs()` on termination to send what is still queued (bounded wait).

type Attributes = Record<string, string | number | boolean>;

let client: PostHog | null | undefined;

function getClient(): PostHog | null {
  if (client !== undefined) return client;
  const token = process.env.POSTHOG_PROJECT_TOKEN?.trim();
  if (!token) {
    client = null;
    if (process.env.NODE_ENV !== 'production') {
      console.warn(
        'POSTHOG_PROJECT_TOKEN variable required by PostHog is missing or un-configured, this causes events to be silently missed. This error stops appearing once POSTHOG_PROJECT_TOKEN is configured',
      );
    }
    return client;
  }
  try {
    client = new PostHog(token, {
      host: process.env.POSTHOG_HOST?.trim() || undefined,
      logs: { serviceName: process.env.OTEL_SERVICE_NAME?.trim() || 'mithran-backend' },
    });
  } catch {
    client = null;
  }
  return client;
}

function emit(
  level: 'info' | 'warn' | 'error',
  message: string,
  attributes?: Attributes,
) {
  try {
    getClient()?.logger[level](message, attributes);
  } catch {
    // Logging to PostHog must never affect the app's own work.
  }
}

export const postHogLog = {
  info: (message: string, attributes?: Attributes) => emit('info', message, attributes),
  warn: (message: string, attributes?: Attributes) => emit('warn', message, attributes),
  error: (message: string, attributes?: Attributes) => emit('error', message, attributes),
};

export async function shutdownPostHogLogs(): Promise<void> {
  await client?.shutdown(3000).catch(() => undefined);
}
