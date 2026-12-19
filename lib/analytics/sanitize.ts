import type { CaptureResult } from 'posthog-js/dist/module.slim.no-external';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROUTE_WORD = /^[a-z]+(?:-[a-z]+)*$/;
const ID_SEGMENT = ':id';

export const CLIENT_EVENTS = {
  bom_uploaded: { source: ['excel', 'csv'] },
  ai_chat_used: { surface: ['intake'], mode: ['build', 'plan', 'ask', 'part'] },
} as const;

type ClientEventName = keyof typeof CLIENT_EVENTS;

const SDK_EVENTS = new Set(['$pageview', '$identify']);

const SDK_PROPERTIES = new Set([
  'token',
  'distinct_id',
  '$anon_distinct_id',
  '$device_id',
  '$user_id',
  '$session_id',
  '$window_id',
  '$pageview_id',
  '$insert_id',
  '$time',
  '$lib',
  '$lib_version',
  '$os',
  '$os_version',
  '$browser',
  '$browser_version',
  '$browser_language',
  '$device_type',
  '$screen_height',
  '$screen_width',
  '$viewport_height',
  '$viewport_width',
  '$timezone',
  '$timezone_offset',
  '$is_identified',
  '$process_person_profile',
  '$configured_session_timeout_ms',
  '$host',
  '$current_url',
  '$pathname',
]);

const URL_PROPERTIES = ['$current_url', '$pathname'] as const;

const PERSON_PROPERTIES = new Set([
  '$os',
  '$browser',
  '$device_type',
  '$initial_os',
  '$initial_browser',
  '$initial_device_type',
]);

export function routeTemplate(pathname: string): string {
  const path = pathname.split(/[?#]/)[0] ?? '';
  const segments = path
    .split('/')
    .filter(Boolean)
    .map((s) => (ROUTE_WORD.test(s) && s.length <= 40 ? s : ID_SEGMENT));
  return `/${segments.join('/')}`;
}

function pick(
  props: Record<string, unknown> | undefined,
  allowed: (key: string, value: unknown) => boolean,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props ?? {}))
    if (allowed(key, value)) out[key] = value;
  return out;
}

function isClientEvent(name: string): name is ClientEventName {
  return Object.prototype.hasOwnProperty.call(CLIENT_EVENTS, name);
}

function eventPropertyAllowed(event: string, key: string, value: unknown): boolean {
  if (SDK_PROPERTIES.has(key)) return true;
  if (!isClientEvent(event)) return false;
  if (key.endsWith('_id')) return typeof value === 'string' && UUID.test(value);
  const fixed = CLIENT_EVENTS[event] as Record<string, readonly string[] | undefined>;
  const allowed = fixed[key];
  return !!allowed && typeof value === 'string' && allowed.includes(value);
}

function templatedUrl(key: (typeof URL_PROPERTIES)[number], raw: string): string | null {
  try {
    const url = new URL(raw, 'http://placeholder');
    const template = routeTemplate(url.pathname);
    return key === '$current_url' && /^https?:/.test(raw)
      ? `${url.origin}${template}`
      : template;
  } catch {
    return null;
  }
}

export function sanitizeEvent(event: CaptureResult | null): CaptureResult | null {
  if (!event) return null;
  if (!SDK_EVENTS.has(event.event) && !isClientEvent(event.event)) return null;
  const kept = pick(event.properties, (key, value) =>
    eventPropertyAllowed(event.event, key, value),
  );
  const urls: readonly string[] = URL_PROPERTIES;
  const properties = pick(kept, (key) => !urls.includes(key));
  for (const key of URL_PROPERTIES) {
    const raw = kept[key];
    const url = typeof raw === 'string' ? templatedUrl(key, raw) : null;
    if (url !== null) properties[key] = url;
  }
  const result: CaptureResult = {
    uuid: event.uuid,
    event: event.event,
    properties,
    ...(event.timestamp ? { timestamp: event.timestamp } : {}),
  };
  if (event.$set) result.$set = pick(event.$set, (key) => PERSON_PROPERTIES.has(key));
  if (event.$set_once)
    result.$set_once = pick(event.$set_once, (key) => PERSON_PROPERTIES.has(key));
  return result;
}
