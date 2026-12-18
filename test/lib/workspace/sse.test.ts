import { describe, expect, it } from 'vitest';

import { sseFrames } from '@/lib/workspace/sse';

describe('sseFrames', () => {
  it('gives the events of the complete frames, and keeps what is not yet a whole frame', () => {
    expect(
      sseFrames('data: {"type":"text","delta":"Hello"}\n\ndata: {"type":"do'),
    ).toEqual({ events: [{ type: 'text', delta: 'Hello' }], rest: 'data: {"type":"do' });
    expect(sseFrames('data: {"type":"do' + 'ne"}\n\n')).toEqual({
      events: [{ type: 'done' }],
      rest: '',
    });
    expect(sseFrames('')).toEqual({ events: [], rest: '' });
  });

  it('puts a frame together however the stream was cut, one piece at a time', () => {
    const whole =
      'data: {"type":"step","id":"s1","title":"Reading the part","state":"running"}\n\n: ping\n\ndata: {"type":"text","delta":"The cost is $1.99."}\n\ndata: {"type":"done"}\n\n';
    const events: unknown[] = [];
    let rest = '';
    for (const piece of whole.match(/[\s\S]{1,7}/g) ?? []) {
      const read = sseFrames(rest + piece);
      events.push(...read.events);
      rest = read.rest;
    }
    expect(events).toEqual([
      { type: 'step', id: 's1', title: 'Reading the part', state: 'running' },
      { type: 'text', delta: 'The cost is $1.99.' },
      { type: 'done' },
    ]);
    expect(rest).toBe('');
  });

  it('takes a line kept alive with a comment as nothing, and a frame that is not JSON as nothing, without losing the next one', () => {
    expect(sseFrames(': ping\n\ndata: not json\n\ndata: {"type":"done"}\n\n')).toEqual({
      events: [{ type: 'done' }],
      rest: '',
    });
  });

  it('reads frames ended the Windows way, and a frame with other fields beside its data', () => {
    expect(sseFrames('event: message\r\ndata: {"type":"done"}\r\n\r\n')).toEqual({
      events: [{ type: 'done' }],
      rest: '',
    });
  });
});
