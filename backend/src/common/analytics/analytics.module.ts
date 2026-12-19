import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import {
  ProductAnalyticsService,
  analyticsClientFrom,
} from './product-analytics.service';

@Global()
@Module({
  providers: [
    {
      provide: ProductAnalyticsService,
      useFactory: (config: ConfigService) =>
        new ProductAnalyticsService(
          analyticsClientFrom({
            POSTHOG_KEY: config.get<string>('POSTHOG_KEY'),
            POSTHOG_HOST: config.get<string>('POSTHOG_HOST'),
          }),
        ),
      inject: [ConfigService],
    },
  ],
  exports: [ProductAnalyticsService],
})
export class AnalyticsModule {}
