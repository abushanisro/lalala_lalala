import { AskWeb, MAX_ASK_SEARCHES } from '../../../modules/drawing-readings/ask-web';

import type { AiSession } from '../../../common/ai/ai-budget.service';

const found = {
  content: [
    { type: 'server_tool_use', name: 'web_search' },
    {
      type: 'web_search_tool_result',
      content: [
        {
          type: 'web_search_result',
          title: 'Vise jaws guide',
          url: 'https://example.com/jaws',
          page_age: null,
        },
      ],
    },
    {
      type: 'text',
      text: 'Soft jaws are cut to the part; typical set about 200 to 400 USD (Vise jaws guide).',
    },
  ],
  stop_reason: 'end_turn',
};

function session(replies: unknown[]): { s: AiSession; calls: () => number } {
  let n = 0;
  const create = jest.fn(() =>
    Promise.resolve(replies[Math.min(n++, replies.length - 1)]),
  );
  return { s: { create } as unknown as AiSession, calls: () => create.mock.calls.length };
}

describe('AskWeb', () => {
  it('searches once and returns the report with its pages', async () => {
    const { s } = session([found]);
    const out = await new AskWeb(s, []).run({
      query: 'soft jaws for turned flange',
      wanted: 'usual cost',
    });
    expect(out.isError).toBeUndefined();
    expect(out.looked).toBe('Web: soft jaws for turned flange, 1 page');
    expect(JSON.parse(out.content)).toMatchObject({
      report: expect.stringContaining('Soft jaws'),
      pages: [{ url: 'https://example.com/jaws' }],
    });
  });

  it('answers the same words again from what was found, without a second search', async () => {
    const { s, calls } = session([found]);
    const web = new AskWeb(s, []);
    await web.run({ query: 'soft jaws turned flange', wanted: 'x' });
    const again = await web.run({ query: 'Turned flange, soft jaws', wanted: 'y' });
    expect(again.looked).toContain('1 page');
    expect(calls()).toBe(1);
  });

  it('never searches a number from a file name', async () => {
    const { s, calls } = session([found]);
    const out = await new AskWeb(s, ['00303']).run({
      query: 'fixture for 805-01-00303 cover',
      wanted: 'x',
    });
    expect(out.isError).toBe(true);
    expect(calls()).toBe(0);
  });

  it('stops after its searches, and says a failed search failed without counting it', async () => {
    const { s } = session([found]);
    const web = new AskWeb(s, []);
    for (let i = 0; i < MAX_ASK_SEARCHES; i++)
      await web.run({
        query: `fixture topic ${String.fromCharCode(97 + i)}`,
        wanted: 'x',
      });
    const over = await web.run({ query: 'one more topic zebra', wanted: 'x' });
    expect(over.isError).toBe(true);
    expect(over.found).toContain(`${MAX_ASK_SEARCHES} searches`);

    const broken = session([
      {
        content: [
          {
            type: 'web_search_tool_result',
            content: { type: 'web_search_tool_result_error', error_code: 'unavailable' },
          },
        ],
        stop_reason: 'end_turn',
      },
    ]);
    const failed = await new AskWeb(broken.s, []).run({
      query: 'anything here',
      wanted: 'x',
    });
    expect(failed).toMatchObject({
      isError: true,
      found: expect.stringContaining('did not work'),
    });
  });

  it('does not let searches made side by side pass the cap, and gives back the slot of one that failed', async () => {
    const { s, calls } = session([found]);
    const web = new AskWeb(s, [], 2);
    const out = await Promise.all(
      ['jaws one', 'jaws two', 'jaws three', 'jaws four'].map((query) =>
        web.run({ query, wanted: 'x' }),
      ),
    );
    expect(out.filter((o) => o.isError)).toHaveLength(2);
    expect(calls()).toBe(2);

    const bad = new AskWeb(
      {
        create: jest.fn(() => Promise.reject(new Error('down'))),
      } as unknown as AiSession,
      [],
      1,
    );
    expect((await bad.run({ query: 'first words', wanted: 'x' })).found).toContain(
      'could not be made',
    );
    expect((await bad.run({ query: 'other words', wanted: 'x' })).found).toContain(
      'could not be made',
    );
  });
});
