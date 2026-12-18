import {
  MAX_BLOCKS,
  MAX_ENTRIES,
  MAX_ENTRY_IDS,
  SHOW_VIEW_TOOL,
  barsFrom,
  ungroundedInView,
  viewFrom,
  type AskedView,
} from '../../../modules/cost-studio/studio-view';

const asked = (raw: unknown): AskedView => {
  const read = viewFrom(raw);
  if ('error' in read) throw new Error(read.error);
  return read.view;
};

describe('a view the chat asks for', () => {
  it('is its title and its blocks, each cut to what the page draws', () => {
    expect(
      asked({
        title: '  On the 3 Axis Mill  ',
        blocks: [
          { kind: 'route', route: ' three-axis ' },
          { kind: 'routes' },
          { kind: 'callout', tone: 'warning', text: 'It cannot make the part.' },
          { kind: 'callout', tone: 'loud', text: 'A tone that is none is info.' },
          {
            kind: 'metrics',
            items: [
              { label: 'Cost per part', value: '$3.50', note: 'without tooling' },
              { label: 'Cycle', value: '12.35 min' },
              { label: '', value: 'no label' },
            ],
          },
          {
            kind: 'table',
            title: 'Operations',
            columns: ['Operation', 'Cost'],
            rows: [
              ['Face Mill', '$2.25', 'a cell past the columns'],
              ['', ''],
              ['Deburring', '$0.750'],
            ],
          },
          {
            kind: 'bars',
            title: 'Cost per part',
            items: [
              { label: '3 Axis Mill', value: '$3.50' },
              { label: '5 Axis Mill', value: '$4.00' },
            ],
          },
          { kind: 'text', text: 'Two routes  were\tcompared.' },
        ],
      }),
    ).toEqual({
      title: 'On the 3 Axis Mill',
      place: 'panel',
      blocks: [
        { kind: 'route', route: 'three-axis' },
        { kind: 'routes' },
        { kind: 'callout', tone: 'warning', text: 'It cannot make the part.' },
        { kind: 'callout', tone: 'info', text: 'A tone that is none is info.' },
        {
          kind: 'metrics',
          items: [
            { label: 'Cost per part', value: '$3.50', note: 'without tooling' },
            { label: 'Cycle', value: '12.35 min', note: '' },
          ],
        },
        {
          kind: 'table',
          title: 'Operations',
          columns: ['Operation', 'Cost'],
          rows: [
            ['Face Mill', '$2.25'],
            ['Deburring', '$0.750'],
          ],
        },
        {
          kind: 'bars',
          title: 'Cost per part',
          items: [
            { label: '3 Axis Mill', value: '$3.50' },
            { label: '5 Axis Mill', value: '$4.00' },
          ],
        },
        { kind: 'text', text: 'Two routes were compared.' },
      ],
    });
  });

  it('leaves out a block that holds nothing or is of no kind, keeps at most eight, and is refused when none is left', () => {
    expect(
      asked({
        title: '',
        blocks: [
          { kind: 'html', text: '<script>' },
          { kind: 'text', text: '  ' },
          { kind: 'route' },
          { kind: 'table', columns: ['A'], rows: [] },
          { kind: 'text', text: 'Kept.' },
        ],
      }),
    ).toEqual({
      title: 'View',
      place: 'panel',
      blocks: [{ kind: 'text', text: 'Kept.' }],
    });
    expect(
      asked({
        title: 'Many',
        blocks: Array.from({ length: 20 }, (_, i) => ({
          kind: 'text',
          text: `Block ${i}`,
        })),
      }).blocks,
    ).toHaveLength(MAX_BLOCKS);
    for (const none of [
      null,
      'a view',
      {},
      { title: 'Empty', blocks: [] },
      { title: 'Nothing', blocks: [{ kind: 'metrics', items: [] }] },
    ]) {
      expect(viewFrom(none)).toEqual({
        error: expect.stringContaining('A view needs at least one block'),
      });
    }
  });

  it('is asked for through a tool that says every number must be one a tool returned', () => {
    expect(SHOW_VIEW_TOOL.name).toBe('show_view');
    expect(SHOW_VIEW_TOOL.description).toMatch(
      /Every number you write in a block must be one a tool returned in this turn/,
    );
    expect(SHOW_VIEW_TOOL.description).toMatch(/It changes nothing of the part/);
  });
});

describe('the numbers of a view the chat wrote', () => {
  const given = [3.5, 4, 12.35, 548.28, 3, 5];
  const written = (blocks: unknown[], title = 'Routes'): AskedView =>
    asked({ title, blocks });

  it('are all given when every figure is one a tool returned, written as money or with a unit', () => {
    expect(
      ungroundedInView(
        written([
          {
            kind: 'metrics',
            items: [
              { label: 'Cost per part', value: '$3.50' },
              { label: 'In rupees', value: '₹548.28' },
              { label: 'Cycle', value: '12.35 min' },
            ],
          },
          {
            kind: 'table',
            columns: ['Route', 'Cost'],
            rows: [
              ['3 Axis Mill', '$3.50'],
              ['5 Axis Mill', '$4.00'],
            ],
          },
          {
            kind: 'bars',
            title: 'Cost',
            items: [
              { label: '3 Axis Mill', value: '$3.50' },
              { label: '5 Axis Mill', value: '$4.00' },
            ],
          },
        ]),
        given,
      ),
    ).toEqual([]);
  });

  it('names each figure nobody gave, with the block it stands in: a worked-out figure is not shown', () => {
    expect(
      ungroundedInView(
        written([
          {
            kind: 'metrics',
            items: [
              { label: 'Saving', value: '$0.50' },
              { label: 'Cost per part', value: '$3.50' },
            ],
          },
          { kind: 'table', columns: ['Route', 'Cost'], rows: [['3 Axis Mill', '$3.49']] },
          { kind: 'bars', title: 'Cost', items: [{ label: 'Lathe', value: '$9.99' }] },
        ]),
        given,
      ),
    ).toEqual([
      { where: 'block 1 (metrics)', value: 0.5 },
      { where: 'block 2 (table)', value: 3.49 },
      { where: 'block 3 (bars)', value: 9.99 },
    ]);
  });

  it('lets a sentence, a label or a heading hold a small whole number (a count, part of a name), but never a figure cell', () => {
    expect(
      ungroundedInView(
        written(
          [
            { kind: 'text', text: 'The route has 7 operations in 2 setups.' },
            {
              kind: 'callout',
              tone: 'warning',
              text: 'A 250 mm table is too small by 1.5 mm.',
            },
            {
              kind: 'metrics',
              items: [{ label: 'Setups', value: '2', note: 'of 7 operations' }],
            },
          ],
          'The 9 routes',
        ),
        given,
      ),
    ).toEqual([
      { where: 'block 2 (callout)', value: 250 },
      { where: 'block 2 (callout)', value: 1.5 },
      { where: 'block 3 (metrics)', value: 2 },
    ]);
  });

  it('has nothing to check in a block the application fills', () => {
    expect(
      ungroundedInView(
        written([{ kind: 'route', route: 'three-axis' }, { kind: 'routes' }]),
        [],
      ),
    ).toEqual([]);
  });
});

describe('a list the person can press', () => {
  it('is its entries, each with what it says and the ids of what of the part it is about', () => {
    expect(
      asked({
        title: 'What to watch',
        blocks: [
          {
            kind: 'list',
            title: '  Design  points ',
            entries: [
              {
                title: ' Deep holes ',
                text: 'Six holes are\tdeep for their size.',
                tone: 'critical',
                tag: 'Critical',
                value: '6 holes',
                features: ['d1', ' f3 ', 'f3', ''],
                occurrence: null,
              },
              { title: 'The second pocket', features: ['f2'], occurrence: 2 },
              { title: 'The part as a whole', tone: 'loud', features: 'f1' },
              { title: '  ', text: 'An entry with no title is none.' },
            ],
          },
        ],
      }).blocks,
    ).toEqual([
      {
        kind: 'list',
        title: 'Design points',
        entries: [
          {
            title: 'Deep holes',
            text: 'Six holes are deep for their size.',
            tone: 'critical',
            tag: 'Critical',
            value: '6 holes',
            features: ['d1', 'f3'],
            occurrence: null,
          },
          {
            title: 'The second pocket',
            text: '',
            tone: null,
            tag: '',
            value: '',
            features: ['f2'],
            occurrence: 2,
          },
          {
            title: 'The part as a whole',
            text: '',
            tone: null,
            tag: '',
            value: '',
            features: [],
            occurrence: null,
          },
        ],
      },
    ]);
    expect(
      viewFrom({ title: 'Empty', blocks: [{ kind: 'list', entries: [{ title: '' }] }] }),
    ).toEqual({ error: expect.stringContaining('A view needs at least one block') });
  });

  it('keeps at most twelve entries and twelve ids to an entry', () => {
    const list = asked({
      title: 'Many',
      blocks: [
        {
          kind: 'list',
          entries: Array.from({ length: 20 }, (_, i) => ({
            title: `Point ${i}`,
            features: Array.from({ length: 30 }, (_, f) => `f${f + 1}`),
          })),
        },
      ],
    }).blocks[0];
    expect(
      list?.kind === 'list'
        ? [list.entries.length, list.entries[0]?.features.length]
        : null,
    ).toEqual([MAX_ENTRIES, MAX_ENTRY_IDS]);
  });

  it('holds only numbers a tool returned: a small count may stand in its words, a figure in its value must be given', () => {
    const view = asked({
      title: 'Design points',
      blocks: [
        {
          kind: 'list',
          title: 'The 3 issues',
          entries: [
            {
              title: 'Deep holes',
              text: 'The 6 holes reach 8.2 times their diameter, over the limit of 5.',
              value: '8.2',
              tag: 'Critical',
            },
            { title: 'Thin wall', text: 'A wall of 0.4 mm.', value: '40 faces' },
          ],
        },
      ],
    });
    expect(ungroundedInView(view, [8.2, 6])).toEqual([
      { where: 'block 1 (list)', value: 0.4 },
      { where: 'block 1 (list)', value: 40 },
    ]);
    expect(ungroundedInView(view, [8.2, 0.4, 40])).toEqual([]);
  });
});

describe('where a view is put', () => {
  const blocks = {
    list: { kind: 'list', entries: [{ title: 'Deep holes' }] },
    text: { kind: 'text', text: 'Words.' },
    routes: { kind: 'routes' },
  };
  it('is where the chat says', () => {
    expect(asked({ title: 'A', place: 'panel', blocks: [blocks.list] }).place).toBe(
      'panel',
    );
    expect(asked({ title: 'A', place: 'chat', blocks: [blocks.routes] }).place).toBe(
      'chat',
    );
  });

  it('is the conversation for a list and the panel for anything else, when the chat does not say', () => {
    expect(asked({ title: 'A', blocks: [blocks.text, blocks.list] }).place).toBe('chat');
    expect(asked({ title: 'A', blocks: [blocks.text] }).place).toBe('panel');
    expect(asked({ title: 'A', blocks: [blocks.list, blocks.routes] }).place).toBe(
      'panel',
    );
    expect(asked({ title: 'A', place: 'window', blocks: [blocks.list] }).place).toBe(
      'chat',
    );
  });

  it('is offered to the model with the list block and its entries', () => {
    const schema = SHOW_VIEW_TOOL.input_schema as {
      properties: {
        place: { enum: string[] };
        blocks: {
          items: {
            properties: {
              kind: { enum: string[] };
              entries: {
                maxItems: number;
                items: { properties: Record<string, unknown> };
              };
            };
          };
        };
      };
    };
    expect(schema.properties.place.enum).toEqual(['chat', 'panel']);
    expect(schema.properties.blocks.items.properties.kind.enum).toContain('list');
    expect(schema.properties.blocks.items.properties.entries.maxItems).toBe(MAX_ENTRIES);
    expect(
      Object.keys(schema.properties.blocks.items.properties.entries.items.properties),
    ).toEqual(['title', 'text', 'tone', 'tag', 'value', 'features', 'occurrence']);
    expect(SHOW_VIEW_TOOL.description).toMatch(
      /Pressing an entry lights up exactly its own features in the 3D model, and nothing else/,
    );
  });
});

describe('bars', () => {
  it('are as long as their figure is of the largest', () => {
    expect(
      barsFrom([
        { label: '3 Axis Mill', value: '$3.50' },
        { label: '5 Axis Mill', value: '$4.00' },
        { label: 'Lathe', value: '₹2' },
      ]),
    ).toEqual({
      items: [
        { label: '3 Axis Mill', value: '$3.50', share: 0.875 },
        { label: '5 Axis Mill', value: '$4.00', share: 1 },
        { label: 'Lathe', value: '₹2', share: 0.5 },
      ],
    });
  });

  it('cannot be drawn without a figure, or with none above zero', () => {
    expect(barsFrom([{ label: 'Lathe', value: 'not priced' }])).toEqual({
      error: expect.stringContaining('The bar "Lathe" has no figure'),
    });
    expect(barsFrom([{ label: 'Free', value: '$0.00' }])).toEqual({
      error: 'Bars need at least one figure above zero.',
    });
  });
});
