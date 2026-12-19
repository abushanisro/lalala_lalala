import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_INGEST_HOST,
  INGEST_PATH,
  analyticsKeyOf,
  ingestHostOf,
  ingestRewrites,
  uiHostOf,
} from '@/lib/analytics/ingest';
import {
  analyticsConfig,
  createProductAnalytics,
} from '@/lib/analytics/product-analytics';
import { routeTemplate, sanitizeEvent } from '@/lib/analytics/sanitize';

import type { CaptureResult } from 'posthog-js/dist/module.slim.no-external';

const USER = '6f1c2b8e-0d4a-4c8e-9a51-2f7d3e9b1a10';
const BOM = 'b1c2d3e4-f5a6-4b7c-8d9e-0f1a2b3c4d5e';
const ITEM = 'a3b4c5d6-e7f8-4a1b-9c2d-3e4f5a6b7c8d';
const LEAKS = [
  'Bracket housing rev C',
  'PN-4471-220',
  'engineer@customer.example',
  '1234.56',
  'customer-drawing.pdf',
];

function event(
  name: string,
  properties: Record<string, unknown>,
  extra: Partial<CaptureResult> = {},
) {
  return { uuid: 'u', event: name, properties, ...extra };
}

function fakePostHog() {
  return { init: vi.fn(), capture: vi.fn(), identify: vi.fn(), reset: vi.fn() };
}

async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ingest settings', () => {
  it('adds no rewrite and no key when analytics is not configured', () => {
    expect(analyticsKeyOf({})).toBeNull();
    expect(analyticsKeyOf({ NEXT_PUBLIC_POSTHOG_KEY: '  ' })).toBeNull();
    expect(ingestRewrites({})).toEqual([]);
    expect(
      ingestRewrites({ NEXT_PUBLIC_POSTHOG_HOST: 'https://eu.i.posthog.com' }),
    ).toEqual([]);
  });

  it('proxies /ingest to the EU cloud by default', () => {
    expect(ingestRewrites({ NEXT_PUBLIC_POSTHOG_KEY: 'phc_test' })).toEqual([
      { source: `${INGEST_PATH}/:path*`, destination: `${DEFAULT_INGEST_HOST}/:path*` },
    ]);
    expect(uiHostOf(DEFAULT_INGEST_HOST)).toBe('https://eu.posthog.com');
  });

  it('refuses an ingest host that is not https', () => {
    expect(() =>
      ingestHostOf({ NEXT_PUBLIC_POSTHOG_HOST: 'http://collector.example' }),
    ).toThrow();
    expect(ingestHostOf({ NEXT_PUBLIC_POSTHOG_HOST: 'https://us.i.posthog.com/' })).toBe(
      'https://us.i.posthog.com',
    );
  });
});

describe('createProductAnalytics', () => {
  it('never loads the library without a key', async () => {
    vi.stubGlobal('window', {});
    const load = vi.fn();
    const analytics = createProductAnalytics(null, '', load);
    analytics.pageview(`/projects/${USER}`);
    analytics.identify(USER);
    analytics.bomImported(BOM, 'excel');
    analytics.intakeMessage('ask');
    await settle();
    expect(analytics.enabled()).toBe(false);
    expect(load).not.toHaveBeenCalled();
  });

  it('starts with every automatic capture off and sends through /ingest', async () => {
    vi.stubGlobal('window', {});
    const ph = fakePostHog();
    const analytics = createProductAnalytics('phc_test', DEFAULT_INGEST_HOST, () =>
      Promise.resolve(ph as never),
    );
    analytics.pageview(`/projects/${USER}/bom/${BOM}?search=Bracket`);
    analytics.identify(USER);
    analytics.identify(USER);
    await settle();
    expect(ph.init).toHaveBeenCalledTimes(1);
    expect(ph.init).toHaveBeenCalledWith(
      'phc_test',
      analyticsConfig('https://eu.posthog.com'),
    );
    expect(analyticsConfig(null)).toMatchObject({
      api_host: '/ingest',
      autocapture: false,
      capture_pageview: false,
      capture_pageleave: false,
      disable_session_recording: true,
      disable_surveys: true,
      disable_external_dependency_loading: true,
      advanced_disable_flags: true,
      persistence: 'localStorage',
      person_profiles: 'identified_only',
      save_referrer: false,
      save_campaign_params: false,
    });
    expect(ph.capture).toHaveBeenCalledWith('$pageview', {
      $pathname: '/projects/:id/bom/:id',
    });
    expect(ph.identify).toHaveBeenCalledTimes(1);
    expect(ph.identify).toHaveBeenCalledWith(USER);
  });

  it('sends one page view per page, not one per render', async () => {
    vi.stubGlobal('window', {});
    const ph = fakePostHog();
    const analytics = createProductAnalytics('phc_test', DEFAULT_INGEST_HOST, () =>
      Promise.resolve(ph as never),
    );
    analytics.pageview('/projects');
    analytics.pageview('/projects');
    analytics.pageview(`/projects/${USER}`);
    await settle();
    expect(ph.capture).toHaveBeenCalledTimes(2);
  });

  it('resets only after someone was identified', async () => {
    vi.stubGlobal('window', {});
    const ph = fakePostHog();
    const analytics = createProductAnalytics('phc_test', DEFAULT_INGEST_HOST, () =>
      Promise.resolve(ph as never),
    );
    analytics.reset();
    analytics.identify(USER);
    analytics.reset();
    await settle();
    expect(ph.reset).toHaveBeenCalledTimes(1);
  });

  it('keeps the app working when the library cannot load', async () => {
    vi.stubGlobal('window', {});
    const analytics = createProductAnalytics('phc_test', DEFAULT_INGEST_HOST, () =>
      Promise.reject(new Error('blocked')),
    );
    expect(() => {
      analytics.pageview('/projects');
    }).not.toThrow();
    await settle();
  });
});

describe('routeTemplate', () => {
  it('replaces ids and drops query and hash', () => {
    expect(routeTemplate(`/projects/${USER}/bom/${BOM}/items/${ITEM}?q=Bracket#x`)).toBe(
      '/projects/:id/bom/:id/items/:id',
    );
    expect(routeTemplate('/mhr-database/123')).toBe('/mhr-database/:id');
    expect(routeTemplate('/')).toBe('/');
  });
});

describe('sanitizeEvent', () => {
  it('drops every event that is not on the list', () => {
    for (const name of [
      '$autocapture',
      '$pageleave',
      '$web_vitals',
      '$exception',
      '$rageclick',
      'part_named',
    ])
      expect(sanitizeEvent(event(name, { token: 't' }))).toBeNull();
  });

  it('reduces page addresses to route templates and drops referrer and title', () => {
    const out = sanitizeEvent(
      event('$pageview', {
        token: 't',
        $current_url: `https://app.emithran.com/projects/${USER}/bom/${BOM}?part=${encodeURIComponent('Bracket housing rev C')}`,
        $pathname: `/projects/${USER}`,
        $referrer: 'https://mail.customer.example/inbox',
        $title: LEAKS[0],
        $initial_referrer: 'x',
      }),
    );
    expect(out?.properties).toEqual({
      token: 't',
      $current_url: 'https://app.emithran.com/projects/:id/bom/:id',
      $pathname: '/projects/:id',
    });
  });

  it('keeps only fixed values and ids on the app events', () => {
    const out = sanitizeEvent(
      event('bom_uploaded', {
        token: 't',
        bom_id: BOM,
        source: 'excel',
        file_name: LEAKS[4],
        items: 42,
        cost: 1234.56,
        name: LEAKS[0],
      }),
    );
    expect(out?.properties).toEqual({ token: 't', bom_id: BOM, source: 'excel' });
    const bad = sanitizeEvent(
      event('ai_chat_used', { surface: 'intake', mode: LEAKS[2], bom_id: LEAKS[1] }),
    );
    expect(bad?.properties).toEqual({ surface: 'intake' });
  });

  it('keeps no person property but device facts', () => {
    const out = sanitizeEvent(
      event(
        '$identify',
        { token: 't', distinct_id: USER },
        {
          $set: { email: LEAKS[2], name: LEAKS[0], $os: 'Mac OS X' },
          $set_once: {
            $initial_current_url: 'https://app.emithran.com/?q=x',
            $initial_os: 'Mac OS X',
          },
          $unset: ['x'],
        },
      ),
    );
    expect(out?.$set).toEqual({ $os: 'Mac OS X' });
    expect(out?.$set_once).toEqual({ $initial_os: 'Mac OS X' });
    expect(out?.$unset).toBeUndefined();
  });

  it('never lets a name, email or amount through', () => {
    const names = ['$pageview', '$identify', 'bom_uploaded', 'ai_chat_used'];
    for (const name of names) {
      const out = sanitizeEvent(
        event(
          name,
          Object.fromEntries(
            LEAKS.flatMap((leak, i) => [
              [`field_${i}`, leak],
              [`field_${i}_id`, leak],
              ['$title', leak],
              ['$referrer', leak],
              ['source', leak],
              ['mode', leak],
            ]),
          ),
          { $set: { email: LEAKS[2] }, $set_once: { name: LEAKS[0] } },
        ),
      );
      const text = JSON.stringify(out);
      for (const leak of LEAKS) expect(text).not.toContain(leak);
    }
  });
});

describe('analytics stays optional in the bundle', () => {
  function files(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : files(path);
      return /\.(ts|tsx)$/.test(name) ? [path] : [];
    });
  }

  it('imports posthog-js only as types or through the lazy loader', () => {
    const root = process.cwd();
    const offenders = ['app', 'components', 'lib', 'hooks']
      .flatMap((dir) => files(join(root, dir)))
      .filter((path) => {
        const text = readFileSync(path, 'utf8');
        return /from ['"]posthog-js/.test(text.replace(/import type [^;]+;/g, ''));
      });
    expect(offenders).toEqual([]);
  });

  it('uses the slim build that has no autocapture, replay or survey code', () => {
    const text = readFileSync(
      join(process.cwd(), 'lib/analytics/product-analytics.ts'),
      'utf8',
    );
    expect(text).toContain("import('posthog-js/dist/module.slim.no-external')");
    expect(analyticsConfig(null).autocapture).toBe(false);
  });
});
