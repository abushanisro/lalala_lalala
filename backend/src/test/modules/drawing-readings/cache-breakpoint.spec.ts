import type Anthropic from '@anthropic-ai/sdk';
import { withCacheBreakpoint } from '../../../modules/drawing-readings/cache-breakpoint';

type Block = { type: string; cache_control?: unknown };
const blocksOf = (m: Anthropic.MessageParam): Block[] => m.content as unknown as Block[];

describe('withCacheBreakpoint', () => {
  it('puts the breakpoint on the last block of the last message, and only there', () => {
    const messages: Anthropic.MessageParam[] = [
      { role: 'user', content: [{ type: 'text', text: 'drawing and words' }] },
      {
        role: 'assistant',
        content: [
          { type: 'tool_use', id: 't1', name: 'search_raw_materials', input: {} },
        ],
      },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 't1', content: 'found' },
          { type: 'text', text: 'wrap up' },
        ],
      },
    ];
    const sent = withCacheBreakpoint(messages);
    expect(blocksOf(sent[2]!).map((b) => b.cache_control)).toEqual([
      undefined,
      { type: 'ephemeral' },
    ]);
    expect(blocksOf(sent[0]!)[0]!.cache_control).toBeUndefined();
    expect(blocksOf(sent[1]!)[0]!.cache_control).toBeUndefined();
  });

  it('never changes the messages the caller keeps', () => {
    const messages: Anthropic.MessageParam[] = [
      { role: 'user', content: [{ type: 'text', text: 'x' }] },
    ];
    withCacheBreakpoint(messages);
    expect(blocksOf(messages[0]!)[0]!.cache_control).toBeUndefined();
  });

  it('a message written as a string becomes one text block with the breakpoint', () => {
    const sent = withCacheBreakpoint([{ role: 'user', content: 'a question' }]);
    expect(blocksOf(sent[0]!)).toEqual([
      { type: 'text', text: 'a question', cache_control: { type: 'ephemeral' } },
    ]);
  });

  it('an empty conversation, or an empty text, is sent as it is', () => {
    expect(withCacheBreakpoint([])).toEqual([]);
    const empty: Anthropic.MessageParam[] = [{ role: 'user', content: '' }];
    expect(withCacheBreakpoint(empty)).toEqual(empty);
  });
});
