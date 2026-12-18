import { BadGatewayException } from '@nestjs/common';

import {
  DRAWING_READING_MODEL,
  DrawingReadingsService,
} from '../../../modules/drawing-readings/drawing-readings.service';
import {
  DRAWING_SIZE_SCHEMA,
  DRAWING_SIZE_SYSTEM,
  MAX_SIZE_ESTIMATES,
  sizesFromAi,
} from '../../../modules/drawing-readings/drawing-size';

import type { AiBudgetService } from '../../../common/ai/ai-budget.service';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const block = (over: Record<string, unknown> = {}) => ({
  kind: 'block',
  lengthMm: 120,
  widthMm: 80,
  heightMm: 40,
  diameterMm: null,
  why: ' Length from the 4 x 30 hole pitch;\n height scaled from the side view. ',
  ...over,
});
const turned = (over: Record<string, unknown> = {}) => ({
  kind: 'turned',
  lengthMm: 120,
  widthMm: null,
  heightMm: null,
  diameterMm: 80,
  why: 'The largest diameter and the stepped lengths.',
  ...over,
});

describe("the estimates of a part's overall size", () => {
  it('writes each as a person types a size: a block largest first, a turned part as its diameter and length', () => {
    expect(
      sizesFromAi({
        sizes: [block({ lengthMm: 40, widthMm: 120.04, heightMm: 80 }), turned()],
      }),
    ).toEqual([
      {
        size: '120 x 80 x 40 mm',
        why: 'Length from the 4 x 30 hole pitch; height scaled from the side view.',
      },
      { size: 'Ø80 x 120 mm', why: 'The largest diameter and the stepped lengths.' },
    ]);
  });

  it('drops what is not a size a part can have, and gives each size once', () => {
    const bad = [
      block({ heightMm: null }),
      block({ widthMm: 0 }),
      block({ lengthMm: 20_001 }),
      turned({ diameterMm: null }),
      turned({ lengthMm: Number.NaN }),
      { kind: 'sheet', lengthMm: 1, widthMm: 1, heightMm: 1, diameterMm: null, why: '' },
      null,
      'big',
    ];
    expect(sizesFromAi({ sizes: [...bad, block(), block({ why: 'again' })] })).toEqual([
      {
        size: '120 x 80 x 40 mm',
        why: 'Length from the 4 x 30 hole pitch; height scaled from the side view.',
      },
    ]);
  });

  it('offers a few at most, and none for an answer that holds none', () => {
    expect(
      sizesFromAi({
        sizes: [10, 20, 30, 40, 50, 60, 70].map((lengthMm) => turned({ lengthMm })),
      }),
    ).toHaveLength(MAX_SIZE_ESTIMATES);
    for (const raw of [null, {}, { sizes: 'none' }, { sizes: [] }])
      expect(sizesFromAi(raw)).toEqual([]);
  });

  it("answers in a form the model's structured output takes: every property required, no others", () => {
    const item = DRAWING_SIZE_SCHEMA.properties.sizes.items;
    expect(DRAWING_SIZE_SCHEMA.additionalProperties).toBe(false);
    expect(item.additionalProperties).toBe(false);
    expect([...item.required].sort()).toEqual(Object.keys(item.properties).sort());
  });
});

describe('DrawingReadingsService.estimateSizes', () => {
  const caller = { userId: 'u', organizationId: 'o', accessToken: 't' };
  interface Sent {
    model: string;
    system: string;
    output_config: unknown;
    messages: { content: [unknown, { text: string }] }[];
  }
  function service(answer: { stop_reason?: string; text?: string }, filesMaySend = true) {
    const create = jest.fn((_params: Sent) =>
      Promise.resolve({
        stop_reason: answer.stop_reason ?? 'end_turn',
        content: [
          { type: 'text', text: answer.text ?? JSON.stringify({ sizes: [block()] }) },
        ],
      }),
    );
    const close = jest.fn();
    const open = jest.fn().mockResolvedValue({ create, close });
    return {
      readings: new DrawingReadingsService({
        open,
        filesMaySend: () => filesMaySend,
      } as unknown as AiBudgetService),
      open,
      create,
      close,
    };
  }

  it('asks the drawing reader for the size, with the drawing and what the person wrote, and gives the estimates back checked', async () => {
    const { readings, open, create, close } = service({});
    const result = await readings.estimateSizes(
      { buffer: PNG },
      caller,
      '  a mounting bracket  ',
    );
    expect(result).toEqual({
      sizes: [
        {
          size: '120 x 80 x 40 mm',
          why: 'Length from the 4 x 30 hole pitch; height scaled from the side view.',
        },
      ],
      model: DRAWING_READING_MODEL,
    });
    expect(open).toHaveBeenCalledWith(caller, 'drawing_extraction');
    const [[sent]] = create.mock.calls;
    expect(sent.model).toBe(DRAWING_READING_MODEL);
    expect(sent.system).toBe(DRAWING_SIZE_SYSTEM);
    expect(sent.output_config).toEqual({
      effort: 'high',
      format: { type: 'json_schema', schema: DRAWING_SIZE_SCHEMA },
    });
    expect(sent.messages[0]?.content[0]).toMatchObject({ type: 'image' });
    expect(sent.messages[0]?.content[1].text).toContain(
      'The person who uploaded it wrote: "a mounting bracket"',
    );
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('answers no estimate when the model has none', async () => {
    await expect(
      service({ text: '{"sizes": []}' }).readings.estimateSizes({ buffer: PNG }, caller),
    ).resolves.toEqual({ sizes: [], model: DRAWING_READING_MODEL });
  });

  it.each([
    ['a refusal', { stop_reason: 'refusal' }],
    ['an answer cut short', { stop_reason: 'max_tokens' }],
    ['words that are no answer', { text: 'About 120 mm long.' }],
  ])('answers %s with a bad gateway, and frees the session', async (_name, answer) => {
    const { readings, close } = service(answer);
    await expect(readings.estimateSizes({ buffer: PNG }, caller)).rejects.toThrow(
      BadGatewayException,
    );
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('sends no file where files stay on this server: nothing is opened', async () => {
    const { readings, open } = service({}, false);
    await expect(readings.estimateSizes({ buffer: PNG }, caller)).rejects.toMatchObject({
      response: { code: 'AI_FILES_NOT_AUTHORIZED' },
    });
    expect(open).not.toHaveBeenCalled();
  });
});
