import { AuditService } from '../../../common/audit/audit.service';
import type { BOMItemsService } from '../../../modules/bom-items/bom-items.service';
import type { BOMItemResponseDto } from '../../../modules/bom-items/dto/bom-item-response.dto';
import { CopilotMemoryService } from '../../../modules/copilot/copilot-memory.service';
import {
  CopilotService,
  MAX_TOOL_CALLS_PER_TURN,
} from '../../../modules/copilot/copilot.service';
import type { CopilotChatDto } from '../../../modules/copilot/dto/chat.dto';
import type { CostAggregationService } from '../../../modules/costing/cost-aggregation.service';
import {
  aiBudget,
  configOf,
  fakeAiDatabase,
  fakeAnthropic,
} from '../../support/ai-fakes';

const ITEM_ID = '00000000-0000-4000-8000-000000000001';
const caller = { userId: 'user-1', organizationId: 'org-1', accessToken: 'token' };

describe('copilot tool calls per reply', () => {
  it('runs at most MAX_TOOL_CALLS_PER_TURN of them and answers every other call with an error result', async () => {
    const db = fakeAiDatabase();
    const calls = Array.from({ length: 9 }, (_, i) => ({
      type: 'tool_use',
      id: `t${i}`,
      name: 'no_such_tool',
      input: {},
    }));
    const model = fakeAnthropic([
      { stop_reason: 'tool_use', content: calls },
      { stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }] },
    ]);
    const bomItems = {
      findOne: async () =>
        ({ id: ITEM_ID, name: 'Bracket' }) as unknown as BOMItemResponseDto,
    } as unknown as BOMItemsService;
    const memory = new CopilotMemoryService(db.database, new AuditService(db.database));
    const service = new CopilotService(
      configOf({}),
      bomItems,
      bomItems as never,
      memory,
      {} as CostAggregationService,
      aiBudget(db.database, model.client),
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const dto = {
      bomItemId: ITEM_ID,
      conversationId: '00000000-0000-4000-8000-0000000000c1',
      turn: 1,
      location: 'India',
      messages: [{ role: 'user', content: 'x' }],
    } as CopilotChatDto;
    await service.stream(
      dto,
      await service.prepare(dto, caller),
      () => undefined,
      new AbortController().signal,
    );

    const last = model.requests[1].messages.at(-1) as {
      content: Array<{ tool_use_id: string; content: string; is_error?: boolean }>;
    };
    expect(last.content).toHaveLength(9);
    const notRun = last.content.filter((r) => r.content.startsWith('Not run'));
    expect(notRun).toHaveLength(9 - MAX_TOOL_CALLS_PER_TURN);
    expect(notRun.every((r) => r.is_error)).toBe(true);
  });
});
