import type Anthropic from '@anthropic-ai/sdk';

/**
 * The conversation as one request sends it, with a cache breakpoint on its last block. A planner turn is several calls in a row, each
 * sending everything before it again: the drawing (a picture or a PDF, the largest part of the request) and every lookup so far. With a
 * breakpoint at the end, the next call reads all of that from the cache and only the new block is read afresh. The messages the caller
 * keeps are never changed: the breakpoint is on a copy.
 */
export function withCacheBreakpoint(messages: readonly Anthropic.MessageParam[]): Anthropic.MessageParam[] {
  const last = messages.at(-1);
  if (!last) return [...messages];
  const blocks: Anthropic.ContentBlockParam[] = typeof last.content === 'string'
    ? [{ type: 'text', text: last.content }]
    : [...last.content];
  const end = blocks.at(-1);
  // A block that holds no text (an empty string) cannot carry a breakpoint.
  if (!end || (end.type === 'text' && end.text === '')) return [...messages];
  blocks[blocks.length - 1] = { ...end, cache_control: { type: 'ephemeral' } } as Anthropic.ContentBlockParam;
  return [...messages.slice(0, -1), { role: last.role, content: blocks } as Anthropic.MessageParam];
}
