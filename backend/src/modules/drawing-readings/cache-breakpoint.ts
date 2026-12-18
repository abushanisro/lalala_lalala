import type Anthropic from '@anthropic-ai/sdk';

export function withCacheBreakpoint(
  messages: readonly Anthropic.MessageParam[],
): Anthropic.MessageParam[] {
  const last = messages.at(-1);
  if (!last) return [...messages];
  const blocks: Anthropic.ContentBlockParam[] =
    typeof last.content === 'string'
      ? [{ type: 'text', text: last.content }]
      : [...last.content];
  const end = blocks.at(-1);
  if (!end || (end.type === 'text' && end.text === '')) return [...messages];
  blocks[blocks.length - 1] = {
    ...end,
    cache_control: { type: 'ephemeral' },
  } as Anthropic.ContentBlockParam;
  return [
    ...messages.slice(0, -1),
    { role: last.role, content: blocks } as Anthropic.MessageParam,
  ];
}
