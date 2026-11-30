import { Global, Module } from '@nestjs/common';

import { AiAccountService } from './ai-account.service';
import { AiBudgetService } from './ai-budget.service';

/**
 * Global: every feature that calls the model injects AiBudgetService, the only holder of the Anthropic key. AiAccountService reads
 * the Anthropic account's own cost reports: the budget checks the month's spend against them, and the app shows them.
 */
@Global()
@Module({
  providers: [AiAccountService, AiBudgetService],
  exports: [AiAccountService, AiBudgetService],
})
export class AiModule {}
