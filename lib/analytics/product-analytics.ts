import { INGEST_PATH, analyticsKeyOf, ingestHostOf, uiHostOf } from './ingest';
import { routeTemplate, sanitizeEvent } from './sanitize';

import type { PostHog, PostHogConfig } from 'posthog-js/dist/module.slim.no-external';

type Loader = () => Promise<PostHog>;

export function analyticsConfig(uiHost: string | null): Partial<PostHogConfig> {
  return {
    api_host: INGEST_PATH,
    ui_host: uiHost,
    autocapture: false,
    capture_pageview: false,
    capture_pageleave: false,
    capture_dead_clicks: false,
    capture_exceptions: false,
    capture_heatmaps: false,
    capture_performance: false,
    rageclick: false,
    disable_session_recording: true,
    disable_surveys: true,
    disable_product_tours: true,
    disable_conversations: true,
    disable_web_experiments: true,
    disable_external_dependency_loading: true,
    disable_scroll_properties: true,
    advanced_disable_flags: true,
    advanced_disable_toolbar_metrics: true,
    persistence: 'localStorage',
    person_profiles: 'identified_only',
    save_referrer: false,
    save_campaign_params: false,
    mask_all_text: true,
    mask_all_element_attributes: true,
    respect_dnt: true,
    before_send: sanitizeEvent,
  };
}

const noLibrary: Loader = () => Promise.reject(new Error('analytics is not configured'));

const loadSlimBuild: Loader = process.env.NEXT_PUBLIC_POSTHOG_KEY
  ? () => import('posthog-js/dist/module.slim.no-external').then((m) => m.posthog)
  : noLibrary;

export function createProductAnalytics(
  key: string | null,
  ingestHost: string,
  load: Loader,
) {
  let client: Promise<PostHog | null> | null = null;
  let identified: string | null = null;
  let lastPage: string | null = null;

  const ready = (): Promise<PostHog | null> => {
    if (!key || typeof window === 'undefined') return Promise.resolve(null);
    client ??= load()
      .then((ph) => {
        ph.init(key, analyticsConfig(uiHostOf(ingestHost)));
        return ph;
      })
      .catch(() => null);
    return client;
  };

  const run = (action: (ph: PostHog) => void) => {
    void ready().then((ph) => {
      if (!ph) return;
      try {
        action(ph);
      } catch {
        return;
      }
    });
  };

  return {
    enabled: () => !!key,
    pageview(pathname: string) {
      if (pathname === lastPage) return;
      lastPage = pathname;
      run((ph) => ph.capture('$pageview', { $pathname: routeTemplate(pathname) }));
    },
    identify(userId: string) {
      if (identified === userId) return;
      identified = userId;
      run((ph) => {
        ph.identify(userId);
      });
    },
    reset() {
      if (identified === null) return;
      identified = null;
      run((ph) => {
        ph.reset();
      });
    },
    bomImported(bomId: string, source: 'excel' | 'csv') {
      run((ph) => ph.capture('bom_uploaded', { bom_id: bomId, source }));
    },
    intakeMessage(mode: 'build' | 'plan' | 'ask' | 'part') {
      run((ph) => ph.capture('ai_chat_used', { surface: 'intake', mode }));
    },
  };
}

const env = {
  NEXT_PUBLIC_POSTHOG_KEY: process.env.NEXT_PUBLIC_POSTHOG_KEY,
  NEXT_PUBLIC_POSTHOG_HOST: process.env.NEXT_PUBLIC_POSTHOG_HOST,
};

export const productAnalytics = createProductAnalytics(
  analyticsKeyOf(env),
  analyticsKeyOf(env) ? ingestHostOf(env) : '',
  loadSlimBuild,
);
