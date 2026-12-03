import { ForbiddenException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';

import { aiCalls, projectAiSpend, type AiCall, type AiCallRow, type AiSpendRow, type ProjectAiSpend } from './ai-spend';
import { AI_USAGE_HISTORY_DAYS, summariseAiUsage, type AiUsageRow, type AiUsageSummary } from './ai-usage';
import { AiBudgetService, type AiCaller } from '../../common/ai/ai-budget.service';
import { DatabaseService } from '../../common/database/database.service';

/**
 * Reads the AI usage the budget service recorded, as the signed-in user (the functions of migrations 1166 and 1175), and sums it for
 * the app. It spends no AI. Its one write says which BOM a chat of the New page made, so that chat's calls belong to it.
 */
@Injectable()
export class AiUsageService {
  private readonly logger = new Logger(AiUsageService.name);

  constructor(private readonly database: DatabaseService, private readonly budget: AiBudgetService) {}

  async summary(caller: AiCaller, now: Date = new Date()): Promise<AiUsageSummary> {
    const client = this.database.getUserClient(caller.accessToken);
    const [byDay, today] = await Promise.all([
      client.rpc('ai_usage_summary', { p_organization_id: caller.organizationId, p_days: AI_USAGE_HISTORY_DAYS }),
      client.rpc('ai_usage_today', { p_organization_id: caller.organizationId }),
    ]);
    const error = byDay.error ?? today.error;
    if (error) {
      if (error.code === '42501') throw new ForbiddenException('You are not a member of this organization.');
      this.logger.error(`AI usage read failed user=${caller.userId} org=${caller.organizationId}: ${error.message}`);
      throw new ServiceUnavailableException({ message: 'AI usage could not be read. Try again shortly.', code: 'AI_USAGE_UNAVAILABLE' });
    }
    const totals = (Array.isArray(today.data) ? today.data[0] : today.data) as { user_tokens?: number | string } | null | undefined;
    return summariseAiUsage({
      rows: (byDay.data ?? []) as AiUsageRow[],
      userTokensEverywhere: totals?.user_tokens,
      limits: this.budget.dailyLimits(),
      now,
    });
  }

  /** What a project has cost in AI, in all and for each of its BOMs. A project of another organization is not found. */
  async project(projectId: string, caller: AiCaller): Promise<ProjectAiSpend> {
    const client = this.database.getUserClient(caller.accessToken);
    const [spent, since] = await Promise.all([
      client.rpc('ai_usage_project', { p_organization_id: caller.organizationId, p_project_id: projectId }),
      client.rpc('ai_usage_calls_since'),
    ]);
    const error = spent.error ?? since.error;
    if (error) throw this.refused(error, caller, 'project_not_found', 'Project not found.');
    return projectAiSpend(projectId, (spent.data ?? []) as AiSpendRow[], typeof since.data === 'string' ? since.data : null);
  }

  /**
   * The caller's own latest model calls in this organization, the newest first: what each one spent. A call is recorded before its
   * answer is given back (AiBudgetService), so a call that has just finished is already here.
   */
  async calls(caller: AiCaller, limit: number): Promise<AiCall[]> {
    const { data, error } = await this.database.getUserClient(caller.accessToken).from('ai_usage_calls')
      .select('id, called_at, feature, use_case, model, uncached_input_tokens, cache_read_tokens, cache_write_tokens, output_tokens, cost_usd')
      .eq('organization_id', caller.organizationId).eq('user_id', caller.userId)
      .order('called_at', { ascending: false }).limit(limit);
    if (error) throw this.refused(error, caller, 'not_found', 'Not found.');
    return aiCalls((data ?? []) as AiCallRow[]);
  }

  /**
   * A chat of the New page has made `bomId`: the caller's own calls of that chat that belong to nothing yet (the drawing's reading,
   * the questions asked before anything was created) belong to that BOM and its project from now on. Answers how many calls that was.
   */
  async linkChat(chatId: string, bomId: string, caller: AiCaller): Promise<{ linkedCalls: number }> {
    const linked = await this.database
      .getUserClient(caller.accessToken)
      .rpc('ai_usage_link_chat', { p_organization_id: caller.organizationId, p_chat_id: chatId, p_bom_id: bomId });
    if (linked.error) throw this.refused(linked.error, caller, 'bom_not_found', 'BOM not found.');
    const calls = Number(linked.data ?? 0);
    return { linkedCalls: Number.isFinite(calls) ? calls : 0 };
  }

  private refused(error: { code?: string; message: string }, caller: AiCaller, notFoundCode: string, notFound: string): Error {
    if (error.code === '42501') return new ForbiddenException('You are not a member of this organization.');
    if (error.code === 'P0002') return new NotFoundException({ code: notFoundCode, message: notFound });
    this.logger.error(`AI usage read failed user=${caller.userId} org=${caller.organizationId}: ${error.message}`);
    return new ServiceUnavailableException({ message: 'AI usage could not be read. Try again shortly.', code: 'AI_USAGE_UNAVAILABLE' });
  }
}
