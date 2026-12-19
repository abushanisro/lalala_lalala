import { Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { PostHog } from 'posthog-node';

import {
  isUuid,
  productEventProperties,
  type ProductEventName,
  type ProductEventProps,
} from './product-events';
import { currentRequestAuth } from '../request-context/request-auth-context';

export const DEFAULT_POSTHOG_HOST = 'https://eu.i.posthog.com';
const SHUTDOWN_FLUSH_MS = 5000;

export interface AnalyticsClient {
  capture(message: {
    distinctId: string;
    event: string;
    properties: Record<string, unknown>;
    disableGeoip: boolean;
  }): void;
  shutdown(timeoutMs?: number): Promise<void>;
}

export interface Actor {
  userId: string;
  organizationId?: string | null | undefined;
}

interface AnalyticsEnv {
  POSTHOG_KEY?: string | undefined;
  POSTHOG_HOST?: string | undefined;
}

export function analyticsClientFrom(
  env: AnalyticsEnv,
  create: (key: string, host: string) => AnalyticsClient = (key, host) =>
    new PostHog(key, {
      host,
      flushAt: 20,
      flushInterval: 10_000,
      disableGeoip: true,
    }),
): AnalyticsClient | null {
  const key = env.POSTHOG_KEY?.trim();
  if (!key) return null;
  const host = env.POSTHOG_HOST?.trim().replace(/\/+$/, '');
  if (!host) return create(key, DEFAULT_POSTHOG_HOST);
  return create(key, host);
}

@Injectable()
export class ProductAnalyticsService implements OnApplicationShutdown {
  private readonly logger = new Logger(ProductAnalyticsService.name);

  constructor(private readonly client: AnalyticsClient | null) {}

  get enabled(): boolean {
    return this.client !== null;
  }

  capture<N extends ProductEventName>(
    name: N,
    props: ProductEventProps[N],
    actor?: Actor,
  ): void {
    if (!this.client) return;
    try {
      const request = currentRequestAuth();
      const who = actor ?? request;
      if (!who || !isUuid(who.userId)) return;
      const orgOf = who.organizationId ?? request?.organizationId;
      const organizationId = isUuid(orgOf) ? orgOf.toLowerCase() : null;
      this.client.capture({
        distinctId: who.userId.toLowerCase(),
        event: name,
        properties: {
          ...productEventProperties(name, props),
          ...(organizationId
            ? {
                organization_id: organizationId,
                $set: { organization_id: organizationId },
              }
            : {}),
        },
        disableGeoip: true,
      });
    } catch (e: unknown) {
      this.logger.warn(
        `Product event ${name} was not queued: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  async onApplicationShutdown(): Promise<void> {
    if (!this.client) return;
    try {
      await this.client.shutdown(SHUTDOWN_FLUSH_MS);
    } catch (e: unknown) {
      this.logger.warn(
        `Product events were not flushed: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
}
