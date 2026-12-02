import { MAX_BLOCKS, SHOW_VIEW_TOOL, barsFrom, ungroundedInView, viewFrom, type AskedView } from '../../../modules/cost-studio/studio-view';

const asked = (raw: unknown): AskedView => {
  const read = viewFrom(raw);
  if ('error' in read) throw new Error(read.error);
  return read.view;
};

describe('a view the chat asks for', () => {
  it('is its title and its blocks, each cut to what the page draws', () => {
    expect(asked({
      title: '  On the 3 Axis Mill  ',
      blocks: [
        { kind: 'route', route: ' three-axis ' }, { kind: 'routes' },
        { kind: 'callout', tone: 'warning', text: 'It cannot make the part.' }, { kind: 'callout', tone: 'loud', text: 'A tone that is none is info.' },
        { kind: 'metrics', items: [{ label: 'Cost per part', value: '$3.50', note: 'without tooling' }, { label: 'Cycle', value: '12.35 min' }, { label: '', value: 'no label' }] },
        { kind: 'table', title: 'Operations', columns: ['Operation', 'Cost'], rows: [['Face Mill', '$2.25', 'a cell past the columns'], ['', ''], ['Deburring', '$0.750']] },
        { kind: 'bars', title: 'Cost per part', items: [{ label: '3 Axis Mill', value: '$3.50' }, { label: '5 Axis Mill', value: '$4.00' }] },
        { kind: 'text', text: 'Two routes  were\tcompared.' },
      ],
    })).toEqual({
      title: 'On the 3 Axis Mill',
      blocks: [
        { kind: 'route', route: 'three-axis' }, { kind: 'routes' },
        { kind: 'callout', tone: 'warning', text: 'It cannot make the part.' }, { kind: 'callout', tone: 'info', text: 'A tone that is none is info.' },
        { kind: 'metrics', items: [{ label: 'Cost per part', value: '$3.50', note: 'without tooling' }, { label: 'Cycle', value: '12.35 min', note: '' }] },
        { kind: 'table', title: 'Operations', columns: ['Operation', 'Cost'], rows: [['Face Mill', '$2.25'], ['Deburring', '$0.750']] },
        { kind: 'bars', title: 'Cost per part', items: [{ label: '3 Axis Mill', value: '$3.50' }, { label: '5 Axis Mill', value: '$4.00' }] },
        { kind: 'text', text: 'Two routes were compared.' },
      ],
    });
  });

  it('leaves out a block that holds nothing or is of no kind, keeps at most eight, and is refused when none is left', () => {
    expect(asked({ title: '', blocks: [{ kind: 'html', text: '<script>' }, { kind: 'text', text: '  ' }, { kind: 'route' }, { kind: 'table', columns: ['A'], rows: [] }, { kind: 'text', text: 'Kept.' }] }))
      .toEqual({ title: 'View', blocks: [{ kind: 'text', text: 'Kept.' }] });
    expect(asked({ title: 'Many', blocks: Array.from({ length: 20 }, (_, i) => ({ kind: 'text', text: `Block ${i}` })) }).blocks).toHaveLength(MAX_BLOCKS);
    for (const none of [null, 'a view', {}, { title: 'Empty', blocks: [] }, { title: 'Nothing', blocks: [{ kind: 'metrics', items: [] }] }]) {
      expect(viewFrom(none)).toEqual({ error: expect.stringContaining('A view needs at least one block') });
    }
  });

  it('is asked for through a tool that says every number must be one a tool returned', () => {
    expect(SHOW_VIEW_TOOL.name).toBe('show_view');
    expect(SHOW_VIEW_TOOL.description).toMatch(/Every number you write in a block must be one a tool returned in this turn/);
    expect(SHOW_VIEW_TOOL.description).toMatch(/It changes nothing of the part/);
  });
});

describe('the numbers of a view the chat wrote', () => {
  // What the tools returned in the turn: two costs, a cycle, a rate, and the routes' names with their numbers.
  const given = [3.5, 4, 12.35, 548.28, 3, 5];
  const written = (blocks: unknown[], title = 'Routes'): AskedView => asked({ title, blocks });

  it('are all given when every figure is one a tool returned, written as money or with a unit', () => {
    expect(ungroundedInView(written([
      { kind: 'metrics', items: [{ label: 'Cost per part', value: '$3.50' }, { label: 'In rupees', value: '₹548.28' }, { label: 'Cycle', value: '12.35 min' }] },
      { kind: 'table', columns: ['Route', 'Cost'], rows: [['3 Axis Mill', '$3.50'], ['5 Axis Mill', '$4.00']] },
      { kind: 'bars', title: 'Cost', items: [{ label: '3 Axis Mill', value: '$3.50' }, { label: '5 Axis Mill', value: '$4.00' }] },
    ]), given)).toEqual([]);
  });

  it('names each figure nobody gave, with the block it stands in: a worked-out figure is not shown', () => {
    expect(ungroundedInView(written([
      { kind: 'metrics', items: [{ label: 'Saving', value: '$0.50' }, { label: 'Cost per part', value: '$3.50' }] },
      { kind: 'table', columns: ['Route', 'Cost'], rows: [['3 Axis Mill', '$3.49']] },
      { kind: 'bars', title: 'Cost', items: [{ label: 'Lathe', value: '$9.99' }] },
    ]), given)).toEqual([
      { where: 'block 1 (metrics)', value: 0.5 }, { where: 'block 2 (table)', value: 3.49 }, { where: 'block 3 (bars)', value: 9.99 },
    ]);
  });

  it('lets a sentence, a label or a heading hold a small whole number (a count, part of a name), but never a figure cell', () => {
    // "7 operations" and "2 setups" are counts; 250 and 1.5 are figures wherever they stand.
    expect(ungroundedInView(written([
      { kind: 'text', text: 'The route has 7 operations in 2 setups.' },
      { kind: 'callout', tone: 'warning', text: 'A 250 mm table is too small by 1.5 mm.' },
      { kind: 'metrics', items: [{ label: 'Setups', value: '2', note: 'of 7 operations' }] },
    ], 'The 9 routes'), given)).toEqual([
      { where: 'block 2 (callout)', value: 250 }, { where: 'block 2 (callout)', value: 1.5 }, { where: 'block 3 (metrics)', value: 2 },
    ]);
  });

  it('has nothing to check in a block the application fills', () => {
    expect(ungroundedInView(written([{ kind: 'route', route: 'three-axis' }, { kind: 'routes' }]), [])).toEqual([]);
  });
});

describe('bars', () => {
  it('are as long as their figure is of the largest', () => {
    expect(barsFrom([{ label: '3 Axis Mill', value: '$3.50' }, { label: '5 Axis Mill', value: '$4.00' }, { label: 'Lathe', value: '₹2' }]))
      .toEqual({ items: [{ label: '3 Axis Mill', value: '$3.50', share: 0.875 }, { label: '5 Axis Mill', value: '$4.00', share: 1 }, { label: 'Lathe', value: '₹2', share: 0.5 }] });
  });

  it('cannot be drawn without a figure, or with none above zero', () => {
    expect(barsFrom([{ label: 'Lathe', value: 'not priced' }])).toEqual({ error: expect.stringContaining('The bar "Lathe" has no figure') });
    expect(barsFrom([{ label: 'Free', value: '$0.00' }])).toEqual({ error: 'Bars need at least one figure above zero.' });
  });
});
