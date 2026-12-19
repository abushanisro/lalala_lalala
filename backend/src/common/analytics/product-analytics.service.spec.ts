import { PostHog } from 'posthog-node';

import {
  DEFAULT_POSTHOG_HOST,
  ProductAnalyticsService,
  analyticsClientFrom,
  type AnalyticsClient,
} from './product-analytics.service';
import { productEventProperties } from './product-events';
import { runWithRequestAuth } from '../request-context/request-auth-context';

jest.mock('posthog-node', () => ({ PostHog: jest.fn() }));

const USER = '6f1c2b8e-0d4a-4c8e-9a51-2f7d3e9b1a10';
const ORG = '77acf158-1b2c-4d3e-8f90-123456789abc';
const ITEM = 'a3b4c5d6-e7f8-4a1b-9c2d-3e4f5a6b7c8d';
const BOM = 'b1c2d3e4-f5a6-4b7c-8d9e-0f1a2b3c4d5e';

function fakeClient() {
  const sent: Parameters<AnalyticsClient['capture']>[0][] = [];
  const shutdown = jest.fn((_timeoutMs?: number) => Promise.resolve());
  const client: AnalyticsClient = {
    capture: jest.fn((m) => {
      sent.push(m);
    }),
    shutdown,
  };
  return { client, sent, shutdown };
}

function everyValue(value: unknown): unknown[] {
  if (value && typeof value === 'object')
    return Object.values(value as Record<string, unknown>).flatMap(everyValue);
  return [value];
}

describe('analyticsClientFrom', () => {
  beforeEach(() => jest.mocked(PostHog).mockClear());

  it('creates no client and opens no connection without a key', () => {
    expect(analyticsClientFrom({})).toBeNull();
    expect(
      analyticsClientFrom({
        POSTHOG_KEY: '   ',
        POSTHOG_HOST: 'https://eu.i.posthog.com',
      }),
    ).toBeNull();
    expect(PostHog).not.toHaveBeenCalled();
  });

  it('sends to the EU cloud by default, with GeoIP off', () => {
    analyticsClientFrom({ POSTHOG_KEY: 'phc_test' });
    expect(PostHog).toHaveBeenCalledWith(
      'phc_test',
      expect.objectContaining({ host: DEFAULT_POSTHOG_HOST, disableGeoip: true }),
    );
  });

  it('uses the configured host without a trailing slash', () => {
    const create = jest.fn(() => fakeClient().client);
    analyticsClientFrom(
      { POSTHOG_KEY: 'phc_test', POSTHOG_HOST: 'https://us.i.posthog.com/' },
      create,
    );
    expect(create).toHaveBeenCalledWith('phc_test', 'https://us.i.posthog.com');
  });
});

describe('ProductAnalyticsService', () => {
  it('does nothing without a client, inside or outside a request', async () => {
    const service = new ProductAnalyticsService(null);
    expect(service.enabled).toBe(false);
    expect(() => {
      runWithRequestAuth({ accessToken: 't', userId: USER, organizationId: ORG }, () => {
        service.capture('route_applied', {
          bom_item_id: ITEM,
          process_group: 'Machining',
          route: 'standard',
        });
      });
    }).not.toThrow();
    await expect(service.onApplicationShutdown()).resolves.toBeUndefined();
  });

  it('sends the user id as distinct id and the organization id as a property', () => {
    const { client, sent } = fakeClient();
    new ProductAnalyticsService(client).capture(
      'route_applied',
      { bom_item_id: ITEM, process_group: 'Stock Machining', route: 'standard' },
      { userId: USER, organizationId: ORG },
    );
    expect(sent).toEqual([
      {
        distinctId: USER,
        event: 'route_applied',
        properties: {
          bom_item_id: ITEM,
          process_group: 'stock_machining',
          route: 'standard',
          organization_id: ORG,
          $set: { organization_id: ORG },
        },
        disableGeoip: true,
      },
    ]);
  });

  it('takes the user and organization from the request when no actor is given', () => {
    const { client, sent } = fakeClient();
    const service = new ProductAnalyticsService(client);
    runWithRequestAuth(
      { accessToken: 'secret-token', userId: USER, organizationId: ORG },
      () => {
        service.capture('ai_chat_used', { surface: 'copilot', mode: 'deep_dive' });
      },
    );
    expect(sent[0]?.distinctId).toBe(USER);
    expect(sent[0]?.properties).toEqual({
      surface: 'copilot',
      mode: 'deep_dive',
      organization_id: ORG,
      $set: { organization_id: ORG },
    });
    expect(JSON.stringify(sent)).not.toContain('secret-token');
  });

  it('sends nothing for an actor whose id is not a user id', () => {
    const { client, sent } = fakeClient();
    const service = new ProductAnalyticsService(client);
    service.capture(
      'cam_generated',
      { bom_item_id: ITEM, kind: 'mill' },
      { userId: 'engineer@customer.example' },
    );
    service.capture('cam_generated', { bom_item_id: ITEM, kind: 'mill' });
    expect(sent).toHaveLength(0);
  });

  it('never throws into the caller when the client fails', () => {
    const service = new ProductAnalyticsService({
      capture: () => {
        throw new Error('queue full');
      },
      shutdown: () => Promise.reject(new Error('offline')),
    });
    expect(() => {
      service.capture(
        'quote_produced',
        { bom_item_id: ITEM, quote: 'ex_works', location: 'India' },
        { userId: USER },
      );
    }).not.toThrow();
    return expect(service.onApplicationShutdown()).resolves.toBeUndefined();
  });

  it('flushes the queue on shutdown with a time limit', async () => {
    const { client, shutdown } = fakeClient();
    await new ProductAnalyticsService(client).onApplicationShutdown();
    expect(shutdown).toHaveBeenCalledWith(5000);
  });
});

describe('productEventProperties', () => {
  const leaks = [
    'Bracket housing rev C',
    'PN-4471-220',
    'engineer@customer.example',
    '1234.56',
    '₹ 98,500',
    'customer-drawing.pdf',
  ];

  it('keeps only declared ids, flags and fixed values', () => {
    expect(
      productEventProperties('part_analysed', {
        bom_item_id: ITEM,
        ready: true,
        cad_features: true,
        drawing: false,
        casting_analysis: false,
        cam_programs: true,
        applied_cost: false,
      }),
    ).toEqual({
      bom_item_id: ITEM,
      ready: true,
      cad_features: true,
      drawing: false,
      casting_analysis: false,
      cam_programs: true,
      applied_cost: false,
    });
    expect(
      productEventProperties('bom_uploaded', {
        bom_id: BOM,
        source: 'cad_pack',
        held: false,
      }),
    ).toEqual({ bom_id: BOM, source: 'cad_pack', held: false });
  });

  it('turns any value outside the fixed list into "other"', () => {
    for (const leak of leaks)
      expect(
        productEventProperties('route_applied', {
          bom_item_id: ITEM,
          process_group: leak,
          route: 'standard',
        }).process_group,
      ).toBe('other');
    expect(
      productEventProperties('quote_produced', {
        bom_item_id: ITEM,
        quote: 'ex_works',
        location: 'USA',
      }).location,
    ).toBe('usa');
  });

  it('drops ids that are not UUIDs, undeclared keys, numbers and nested values', () => {
    const props = productEventProperties('cam_generated', {
      bom_item_id: 'PN-4471-220',
      kind: 'lathe',
      ...({
        part_name: 'Bracket housing rev C',
        email: 'engineer@customer.example',
        cost: 1234.56,
        total_inr: 98500,
        project_id: 'Customer project',
        nested: { name: 'x' },
      } as object),
    });
    expect(props).toEqual({ kind: 'lathe' });
  });

  it('never lets a name, email or amount reach a payload of any event', () => {
    const { client, sent } = fakeClient();
    const service = new ProductAnalyticsService(client);
    const actor = { userId: USER, organizationId: ORG };
    const extra = {
      name: leaks[0],
      part_number: leaks[1],
      email: leaks[2],
      cost: 1234.56,
      price: leaks[4],
      file_name: leaks[5],
    };
    service.capture(
      'part_analysed',
      {
        bom_item_id: ITEM,
        ready: true,
        cad_features: true,
        drawing: false,
        casting_analysis: false,
        cam_programs: false,
        applied_cost: false,
        ...extra,
      },
      actor,
    );
    service.capture(
      'cam_generated',
      { bom_item_id: ITEM, kind: leaks[0], ...extra },
      actor,
    );
    service.capture(
      'route_applied',
      { bom_item_id: ITEM, process_group: leaks[1], route: 'custom', ...extra } as never,
      actor,
    );
    service.capture(
      'quote_produced',
      { bom_item_id: ITEM, quote: 'ex_works', location: leaks[4], ...extra } as never,
      actor,
    );
    service.capture(
      'ai_chat_used',
      { surface: 'copilot', mode: leaks[2], ...extra } as never,
      actor,
    );
    service.capture(
      'bom_uploaded',
      { bom_id: BOM, source: leaks[5], held: true, ...extra } as never,
      actor,
    );
    expect(sent).toHaveLength(6);
    const values = sent.flatMap((m) => everyValue(m.properties));
    for (const value of values) {
      expect(typeof value === 'string' || typeof value === 'boolean').toBe(true);
      if (typeof value === 'string')
        expect(value).toMatch(/^([0-9a-f-]{36}|[a-z0-9_]+)$/);
    }
    const text = JSON.stringify(sent);
    for (const leak of leaks) expect(text).not.toContain(leak);
    expect(text).not.toMatch(/@|\d+\.\d+|₹|\$\s?\d/);
  });
});
