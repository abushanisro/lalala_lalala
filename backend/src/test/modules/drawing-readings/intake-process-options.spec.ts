import { BadGatewayException } from '@nestjs/common';

import { AI_MAX_TOKENS, aiFeatureOf } from '../../../common/ai/ai-budget.service';
import { ASK_SEARCH_WEB_TOOL } from '../../../modules/drawing-readings/ask-web';
import {
  INTAKE_PROCESS_OPTIONS_MODEL, IntakeProcessOptionsService, MAX_KNOWN_CHARS, MAX_NOTE_CHARS, MAX_OPTION_ROUNDS, MAX_OPTION_SEARCHES, OPTIONS_WRAP_UP,
} from '../../../modules/drawing-readings/intake-process-options.service';
import { PROCESS_OPTIONS_SYSTEM, SUGGEST_PROCESSES_TOOL } from '../../../modules/drawing-readings/process-options';

import type { AiBudgetService } from '../../../common/ai/ai-budget.service';
import type { ProcessesService } from '../../../modules/processes/processes.service';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const caller = { userId: 'u', organizationId: 'o', accessToken: 't' };
const drawing = [{ buffer: PNG, originalname: 'flange.png' }];

interface Sent { model: string; system: { text: string; cache_control?: unknown }[]; tools: { name: string }[]; output_config: unknown; messages: { role: string; content: { type: string; text?: string; content?: string; is_error?: boolean }[] }[] }
const use = (id: string, name: string, input: unknown) => ({ stop_reason: 'tool_use', content: [{ type: 'thinking', thinking: '' }, { type: 'tool_use', id, name, input }] });
const suggestion = (over: Record<string, unknown> = {}) => ({
  parts: [{
    part: 'Flange', refs: ['flange.png'], understood: 'A round aluminium flange with a bolt circle, turned faces and a bore.',
    options: [
      { processGroup: 'Stock Machining', why: 'Turned faces and a toleranced bore; the quantity is small.' },
      { processGroup: 'Forging', why: 'A round blank suits a forging, though the quantity is low for the dies.' },
      { processGroup: 'Die Casting', why: 'Aluminium casts well, but the die does not pay back at this quantity.' },
      { processGroup: 'Sand Casting', why: 'A cast blank saves stock; the faces would still be machined.' },
    ],
    ...over,
  }],
});
/** The reply of the small call that searches the web: one page found, and a report of it. */
const searched = { stop_reason: 'end_turn', content: [{ type: 'server_tool_use', name: 'web_search' }, { type: 'web_search_tool_result', content: [{ type: 'web_search_result', title: 'How flanges are made', url: 'https://example.com/flanges', page_age: null }] }, { type: 'text', text: 'Flanges are usually forged or machined from bar.' }] };

function service(replies: unknown[], processes: object = { processesByGroup: () => Promise.resolve(new Map([['Stock Machining', ['Band Saw', 'Material Stock']]])) }) {
  let n = 0;
  // Each call is kept as it was sent: the conversation is one list that grows, so a later look at it would show later messages too.
  const sent: Sent[] = [];
  const create = jest.fn((params: Sent) => { sent.push(JSON.parse(JSON.stringify(params)) as Sent); return Promise.resolve(replies[Math.min(n++, replies.length - 1)]); });
  const close = jest.fn();
  const open = jest.fn().mockResolvedValue({ create, close });
  return { options: new IntakeProcessOptionsService({ open, filesMaySend: () => true } as unknown as AiBudgetService, processes as ProcessesService), open, create, close, sent };
}

describe('IntakeProcessOptionsService', () => {
  const before = { groups: process.env.PROCESS_GROUPS, web: process.env.INTAKE_WEB_RESEARCH };
  beforeEach(() => { delete process.env.PROCESS_GROUPS; delete process.env.INTAKE_WEB_RESEARCH; });
  afterAll(() => {
    if (before.groups === undefined) delete process.env.PROCESS_GROUPS; else process.env.PROCESS_GROUPS = before.groups;
    if (before.web === undefined) delete process.env.INTAKE_WEB_RESEARCH; else process.env.INTAKE_WEB_RESEARCH = before.web;
  });

  it('shows the drawing with what was read and written, and gives back each part with its processes, the recommended one first', async () => {
    const { options, open, close, sent } = service([use('s1', 'suggest_processes', suggestion())]);
    const result = await options.suggest('  A flange, 50 a year.  ', 'Material: aluminium 6061', drawing, caller);
    expect(open).toHaveBeenCalledWith(caller, 'drawing_processes');
    expect(result).toMatchObject({ model: INTAKE_PROCESS_OPTIONS_MODEL, lookups: [], notRead: [] });
    expect(result.review?.suggestions[0]?.options.map(option => [option.processGroup, option.available])).toEqual([['Stock Machining', true], ['Forging', true], ['Die Casting', true], ['Sand Casting', true]]);
    const [first] = sent;
    expect(first?.model).toBe('claude-sonnet-5-5');
    expect(first?.system[0]).toEqual({ type: 'text', text: PROCESS_OPTIONS_SYSTEM, cache_control: { type: 'ephemeral' } });
    expect(first?.system[1]?.text).toContain('- Stock Machining: Band Saw, Material Stock');                   // the catalogue, read as the person
    expect(first?.system[1]?.text).toContain('This installation costs all of them.');
    expect(first?.tools).toEqual([ASK_SEARCH_WEB_TOOL, SUGGEST_PROCESSES_TOOL]);
    expect(first?.output_config).toEqual({ effort: 'medium' });
    const [picture, words] = first?.messages[0]?.content ?? [];
    expect(picture?.type).toBe('image');
    expect(words?.text).toContain('Files sent: flange.png.');
    expect(words?.text).toContain('What was read from the drawings\nMaterial: aluminium 6061');
    expect(words?.text).toContain('The person wrote: "A flange, 50 a year."');
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('marks a process this installation does not cost as not available, and tells the model which it costs', async () => {
    process.env.PROCESS_GROUPS = 'Machining,Forging';
    const { options, sent } = service([use('s1', 'suggest_processes', suggestion())]);
    const result = await options.suggest('', '', drawing, caller);
    expect(result.review?.suggestions[0]?.options.map(option => [option.processGroup, option.available])).toEqual([['Stock Machining', true], ['Forging', true], ['Die Casting', false], ['Sand Casting', false]]);
    expect(sent[0]?.system[1]?.text).toMatch(/This installation costs only: .*Stock Machining/);
    expect(sent[0]?.messages[0]?.content.at(-1)?.text).toContain('The person wrote: nothing');
  });

  it('searches the web when the model asks, and keeps only a source the search returned', async () => {
    const withSources = { ...suggestion(), sources: [{ title: 'How flanges are made', url: 'https://example.com/flanges' }, { title: 'Never opened', url: 'https://example.com/other' }] };
    const { options, sent } = service([use('w1', 'search_web', { query: 'how are pipe flanges usually made', wanted: 'the usual process' }), searched, use('s1', 'suggest_processes', withSources)]);
    const result = await options.suggest('', '', drawing, caller);
    expect(result.lookups).toEqual(['Web: how are pipe flanges usually made, 1 page']);
    expect(result.review?.sources).toEqual([{ title: 'How flanges are made', url: 'https://example.com/flanges' }]);
    expect(sent).toHaveLength(3);                                                                 // the model, its search, the model again
  });

  it('gives a refused suggestion back with why, so it is given again, and tells the model to stop searching after its second call', async () => {
    const { options, sent } = service([
      use('s1', 'suggest_processes', suggestion({ options: [{ processGroup: 'Investment Casting', why: 'x' }] })),
      use('s2', 'suggest_processes', suggestion({ understood: 'Costs about $5 each.' })),
      use('s3', 'suggest_processes', suggestion()),
    ]);
    const result = await options.suggest('', '', drawing, caller);
    expect(result.review?.suggestions).toHaveLength(1);
    const back = sent[1]?.messages[2]?.content ?? [];
    expect(back[0]).toMatchObject({ type: 'tool_result', is_error: true });
    expect(back[0]?.content).toContain('"Investment Casting" (for Flange) is not a listed process group.');
    expect(back).toHaveLength(1);                                                                 // no wrap-up after the first call
    expect(sent[2]?.messages[4]?.content.at(-1)).toEqual({ type: 'text', text: OPTIONS_WRAP_UP });
  });

  it('gives no review when the model gives none, and never calls it more than its rounds', async () => {
    const silent = service([{ stop_reason: 'end_turn', content: [{ type: 'text', text: 'I cannot tell.' }] }]);
    expect(await silent.options.suggest('', '', drawing, caller)).toEqual({ review: null, model: INTAKE_PROCESS_OPTIONS_MODEL, lookups: [], notRead: [] });
    expect(silent.close).toHaveBeenCalledTimes(1);
    const stuck = service([use('x', 'no_such_tool', {})]);
    expect((await stuck.options.suggest('', '', drawing, caller)).review).toBeNull();
    expect(stuck.create).toHaveBeenCalledTimes(MAX_OPTION_ROUNDS);
    expect(stuck.close).toHaveBeenCalledTimes(1);
  });

  it('refuses with no file, or a file it cannot show, before any AI is spent, and answers 502 when the model declines', async () => {
    const { options, open } = service([use('s1', 'suggest_processes', suggestion())]);
    await expect(options.suggest('a flange', '', undefined, caller)).rejects.toMatchObject({ response: { code: 'no_file' } });
    await expect(options.suggest('a flange', '', [{ buffer: Buffer.from('hello'), originalname: 'notes.txt' }], caller)).rejects.toMatchObject({ status: 415 });
    expect(open).not.toHaveBeenCalled();
    const declined = service([{ stop_reason: 'refusal', content: [] }]);
    await expect(declined.options.suggest('', '', drawing, caller)).rejects.toBeInstanceOf(BadGatewayException);
    expect(declined.close).toHaveBeenCalledTimes(1);
  });

  it('cuts what the person wrote and what was read to their limits, and suggests by name alone when the catalogue cannot be read', async () => {
    const { options, sent } = service([use('s1', 'suggest_processes', suggestion())], { processesByGroup: () => Promise.reject(new Error('the database is away')) });
    await options.suggest('n'.repeat(MAX_NOTE_CHARS + 50), 'k'.repeat(MAX_KNOWN_CHARS + 50), drawing, caller);
    const words = sent[0]?.messages[0]?.content.at(-1)?.text ?? '';
    expect(words).toContain(`"${'n'.repeat(MAX_NOTE_CHARS)}"`);
    expect(words).not.toContain('n'.repeat(MAX_NOTE_CHARS + 1));
    expect(words).not.toContain('k'.repeat(MAX_KNOWN_CHARS + 1));
    expect(sent[0]?.system[1]?.text).toContain('Process groups the platform can cost: ');
  });

  it('researches less than a question does, has an output backstop of its own, and is counted with the drawing feature', () => {
    expect(MAX_OPTION_SEARCHES).toBe(2);
    expect(AI_MAX_TOKENS.drawing_processes).toBe(12_000);
    expect(aiFeatureOf('drawing_processes')).toBe('drawing_reading');
  });
});
