import { ForbiddenException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';

import { aiSubjectOf } from '../../../common/ai/ai-subject.decorator';
import { projectAiSpend, type AiSpendRow } from '../../../modules/ai-usage/ai-spend';
import { AiUsageService } from '../../../modules/ai-usage/ai-usage.service';
import { aiBudget, fakeAnthropic } from '../../support/ai-fakes';
import { fakeClient, type Result } from '../../support/fake-db-client';

import type { DatabaseService } from '../../../common/database/database.service';

const PROJECT = 'a0000000-0000-4000-8000-0000000000a1', BOM_1 = 'a0000000-0000-4000-8000-0000000000a2', BOM_2 = 'a0000000-0000-4000-8000-0000000000a3';
const CHAT = 'c0000000-0000-4000-8000-0000000000c1';
const row = (bom_id: string | null, calls: number, tokens: [number, number, number, number], cost_usd: number | string): AiSpendRow => ({
  bom_id, calls, uncached_input_tokens: tokens[0], cache_read_tokens: tokens[1], cache_write_tokens: tokens[2], output_tokens: tokens[3], cost_usd,
});

describe('projectAiSpend', () => {
  // The database gives big numbers as text.
  const rows = [row(BOM_2, 2, [1000, 0, 0, 200], '0.004'), row(BOM_1, 3, [12_000, 11_000, 200, 2200], '0.0992'), row(null, 1, [100, 0, 0, 50], 0.0007)];

  it("adds the project up from every BOM and from what was spent on the project alone", () => {
    const spend = projectAiSpend(PROJECT, rows);
    expect(spend.projectId).toBe(PROJECT);
    expect(spend.project).toEqual({ calls: 6, tokens: 26_750, uncachedInputTokens: 13_100, cacheReadTokens: 11_000, cacheWriteTokens: 200, outputTokens: 2450, costUsd: 0.1039 });
  });

  it('lists the BOMs AI was spent on, the dearest first, each with its own tokens and dollars', () => {
    const { boms } = projectAiSpend(PROJECT, rows);
    expect(boms.map(bom => bom.bomId)).toEqual([BOM_1, BOM_2]);
    expect(boms[0]).toEqual({ bomId: BOM_1, calls: 3, tokens: 25_400, uncachedInputTokens: 12_000, cacheReadTokens: 11_000, cacheWriteTokens: 200, outputTokens: 2200, costUsd: 0.0992 });
    expect(boms[1]).toMatchObject({ calls: 2, tokens: 1200, costUsd: 0.004 });
  });

  it('is nothing for a project AI was never spent on, and adds small prices up exactly', () => {
    expect(projectAiSpend(PROJECT, [])).toEqual({ projectId: PROJECT, countedSince: null, project: { calls: 0, tokens: 0, uncachedInputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, costUsd: 0 }, boms: [] });
    const cents = Array.from({ length: 3 }, () => row(BOM_1, 1, [1, 0, 0, 0], 0.1));
    expect(projectAiSpend(PROJECT, cents).project.costUsd).toBe(0.3);
  });
});

describe('AiUsageService: a project and a chat', () => {
  const caller = { userId: 'user-1', organizationId: 'org-1', accessToken: 'token' };
  const service = (rpc: (fn: string, args: unknown) => Result) => {
    const db = fakeClient(() => ({ data: null, error: null }), rpc);
    const database = { getUserClient: () => db.client } as unknown as DatabaseService;
    return { db, usage: new AiUsageService(database, aiBudget(database, fakeAnthropic([]).client)) };
  };

  it("reads a project's spend as the signed-in user, for the organization the request acts for", async () => {
    const { db, usage } = service((fn) => (fn === 'ai_usage_calls_since'
      ? { data: '2026-12-01T04:30:00+00:00', error: null }
      : { data: [row(BOM_1, 3, [12_000, 11_000, 200, 2200], '0.0992')], error: null }));
    const spend = await usage.project(PROJECT, caller);
    expect(db.rpcCalls).toEqual(expect.arrayContaining([{ fn: 'ai_usage_project', args: { p_organization_id: 'org-1', p_project_id: PROJECT } }]));
    expect(db.rpcCalls.map(call => call.fn).sort()).toEqual(['ai_usage_calls_since', 'ai_usage_project']);
    expect(spend.project).toMatchObject({ calls: 3, tokens: 25_400, costUsd: 0.0992 });
    expect(spend.countedSince).toBe('2026-12-01T04:30:00.000Z');
  });

  it("says which BOM a chat made, and how many of the chat's calls became that BOM's", async () => {
    const { db, usage } = service(() => ({ data: 2, error: null }));
    expect(await usage.linkChat(CHAT, BOM_1, caller)).toEqual({ linkedCalls: 2 });
    expect(db.rpcCalls).toEqual([{ fn: 'ai_usage_link_chat', args: { p_organization_id: 'org-1', p_chat_id: CHAT, p_bom_id: BOM_1 } }]);
  });

  it("answers 404 for another organization's project or BOM, 403 to someone who is not a member, and 503 when the usage cannot be read", async () => {
    const missing = service(() => ({ data: null, error: { code: 'P0002', message: 'project x is not in organization org-1' } }));
    await expect(missing.usage.project(PROJECT, caller)).rejects.toMatchObject({ response: { code: 'project_not_found' } });
    await expect(missing.usage.linkChat(CHAT, BOM_1, caller)).rejects.toBeInstanceOf(NotFoundException);
    const stranger = service(() => ({ data: null, error: { code: '42501', message: 'not a member of organization org-1' } }));
    await expect(stranger.usage.project(PROJECT, caller)).rejects.toBeInstanceOf(ForbiddenException);
    const down = service(() => ({ data: null, error: { code: '57P01', message: 'down' } }));
    await expect(down.usage.project(PROJECT, caller)).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});

describe('what a request says its AI is spent on', () => {
  it("is the chat it was sent in, and the BOM that chat has made, from the request's headers", () => {
    expect(aiSubjectOf({ 'x-ai-chat-id': CHAT, 'x-ai-bom-id': BOM_1, 'content-type': 'application/json' })).toEqual({ chatId: CHAT, bomId: BOM_1 });
    expect(aiSubjectOf({ 'x-ai-chat-id': CHAT })).toEqual({ chatId: CHAT });
  });

  it('is nothing when the headers are absent, empty or sent more than once', () => {
    expect(aiSubjectOf({})).toEqual({});
    expect(aiSubjectOf({ 'x-ai-chat-id': '', 'x-ai-bom-id': [BOM_1, BOM_2] })).toEqual({});
  });
});
