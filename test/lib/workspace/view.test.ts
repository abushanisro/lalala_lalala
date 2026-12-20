import { describe, expect, it } from 'vitest';

import type { Entry } from '@/lib/intake/conversation';
import {
  MAX_VIEW_TABS,
  inChat,
  isEntryShown,
  madeBefore,
  minutes,
  toneCounts,
  viewSummary,
  viewTabs,
  viewWords,
  viewsOf,
  type ListEntry,
  type ViewBlock,
} from '@/lib/workspace/view';

const view = (
  id: number,
  itemId = 'I1',
  blocks: ViewBlock[] = [{ kind: 'text', text: 'A note.' }],
): Entry => ({ kind: 'view', id, itemId, title: `View ${id}`, blocks, revision: 3 });

describe('the views a conversation holds', () => {
  const thread: Entry[] = [
    { kind: 'say', id: 1, text: 'Hello' },
    view(2),
    view(3, 'I2'),
    view(4),
    view(5),
    view(6),
    view(7),
    view(8),
  ];

  it('are those of the part that is shown, oldest first', () => {
    expect(viewsOf(thread, 'I1').map((v) => v.id)).toEqual([2, 4, 5, 6, 7, 8]);
    expect(viewsOf(thread, 'I2').map((v) => v.id)).toEqual([3]);
    expect(viewsOf(thread, 'I3')).toEqual([]);
  });

  it('are offered as tabs: the newest few, and always the one that is open, even an old one opened from its card', () => {
    const views = viewsOf(thread, 'I1');
    expect(viewTabs(views, null).map((v) => v.id)).toEqual([5, 6, 7, 8]);
    expect(viewTabs(views, 7).map((v) => v.id)).toEqual([5, 6, 7, 8]);
    expect(viewTabs(views, 2).map((v) => v.id)).toEqual([2, 6, 7, 8]);
    expect(viewTabs(views, 99).map((v) => v.id)).toEqual([5, 6, 7, 8]);
    expect(viewTabs(views.slice(0, 2), null)).toHaveLength(2);
    expect(viewTabs([], null)).toEqual([]);
    expect(MAX_VIEW_TABS).toBe(4);
  });

  it("are the panel's unless the chat made them a card in the conversation: a card is drawn there and is no tab", () => {
    const card: Entry = {
      kind: 'view',
      id: 9,
      itemId: 'I1',
      title: 'Findings',
      place: 'chat',
      blocks: [{ kind: 'text', text: 'A note.' }],
      revision: 3,
    };
    const panel: Entry = {
      kind: 'view',
      id: 10,
      itemId: 'I1',
      title: 'Routes',
      place: 'panel',
      blocks: [{ kind: 'text', text: 'A note.' }],
      revision: 3,
    };
    expect(viewsOf([...thread, card, panel], 'I1').map((v) => v.id)).toEqual([
      2, 4, 5, 6, 7, 8, 10,
    ]);
    expect([inChat(card as never), inChat(panel as never), inChat({})]).toEqual([
      true,
      false,
      false,
    ]);
  });

  it("are of before once the part's cost was applied again", () => {
    expect(madeBefore({ revision: 3 }, 3)).toBe(false);
    expect(madeBefore({ revision: 3 }, 4)).toBe(true);
    expect(madeBefore({ revision: 3 }, 0)).toBe(false);
  });
});

describe('a view in words', () => {
  it('writes a cycle in seconds under a minute, minutes under an hour, else hours', () => {
    expect([0.64, 1.99, 2, 12.3456, 90, 173.4, null].map(minutes)).toEqual([
      '38.4 s',
      '2 min',
      '2 min',
      '12.3 min',
      '1.5 h',
      '2.89 h',
      'Not set',
    ]);
  });

  it('says what a view holds for its card in the chat', () => {
    const route = {
      id: 'r',
      name: 'Route',
      applied: false,
      recommended: false,
      canMake: true,
      notes: [],
      fullyCosted: true,
      costPerPart: 1,
      costPerPartWithTooling: null,
      material: null,
      process: null,
      cycleMinutes: null,
      setups: null,
      operations: [],
      toolingInvestment: null,
      toolingPerPart: null,
    };
    expect(viewSummary([{ kind: 'route', currency: 'USD', symbol: '$', route }])).toBe(
      'A route in full',
    );
    expect(
      viewSummary([
        { kind: 'callout', tone: 'warning', text: 'It cannot make the part.' },
        { kind: 'metrics', items: [] },
        { kind: 'table', title: '', columns: [], rows: [] },
        { kind: 'table', title: '', columns: [], rows: [] },
        { kind: 'bars', title: '', items: [] },
      ]),
    ).toBe('A note, key figures, 2 tables and a comparison');
    expect(
      viewSummary([
        { kind: 'routes', currency: 'USD', symbol: '$', routes: [] },
        { kind: 'text', text: 'Words.' },
      ]),
    ).toBe('The routes side by side and text');
    expect(viewSummary([])).toBe('Nothing to show');
    expect(
      viewSummary([
        { kind: 'callout', tone: 'info', text: 'Seven checks are met.' },
        { kind: 'list', title: '', entries: [] },
      ]),
    ).toBe('A note and a list');
  });

  it('tells the chat what a card in the conversation says, and names a view of the panel by its title', () => {
    const blocks: ViewBlock[] = [
      { kind: 'callout', tone: 'warning', text: 'Two findings need a change.' },
      { kind: 'metrics', items: [{ label: 'Checks met', value: '7', note: '' }] },
      {
        kind: 'list',
        title: 'Findings',
        entries: [
          entry({
            title: 'Faces without draft',
            tag: 'Critical',
            value: '2 faces',
            text: 'Add draft.',
          }),
          entry({ title: 'The material' }),
        ],
      },
      {
        kind: 'bars',
        title: 'Cost per part',
        items: [{ label: 'Before', value: '$1.91', share: 1 }],
      },
      { kind: 'table', title: 'Limits', columns: ['Rule'], rows: [['Draft']] },
    ];
    expect(viewWords({ title: 'Design for manufacturing', place: 'chat', blocks })).toBe(
      '(A card was shown in the chat: Design for manufacturing. Two findings need a change. Checks met 7 Findings: 1. Critical, Faces without draft, 2 faces: Add draft. 2. The material Cost per part: Before $1.91 a table, Limits)',
    );
    expect(viewWords({ title: 'Routes', place: 'panel', blocks })).toBe(
      '(A view was put in the panel beside the chat: Routes)',
    );
    expect(viewWords({ title: 'Routes', blocks })).toBe(
      '(A view was put in the panel beside the chat: Routes)',
    );
    const long = viewWords({
      title: 'Long',
      place: 'chat',
      blocks: [{ kind: 'text', text: 'word '.repeat(600) }],
    });
    expect(long.length).toBeLessThanOrEqual(1501);
    expect(long.endsWith('…)')).toBe(true);
  });
});

const entry = (over: Partial<ListEntry> = {}): ListEntry => ({
  title: 'Entry',
  text: '',
  tone: 'info',
  tag: '',
  value: '',
  shown: null,
  ...over,
});

describe('an entry of a list', () => {
  const holes = {
    label: 'Small holes',
    faces: [[3], [5]],
    occurrence: null,
    ids: ['f1'],
    partial: true as const,
  };

  it('is the one shown when the 3D model lights up its own faces under its own name, whichever of them is zoomed in on', () => {
    const small = entry({ title: 'Small holes', shown: holes });
    expect(isEntryShown(small, holes)).toBe(true);
    expect(isEntryShown(small, { ...holes, occurrence: 1 })).toBe(true);
    expect(
      isEntryShown(
        entry({
          shown: { ...holes, label: 'All four holes', faces: [[2], [3], [4], [5]] },
        }),
        holes,
      ),
    ).toBe(false);
    expect(isEntryShown(small, { ...holes, faces: [[3], [4]] })).toBe(false);
    expect(isEntryShown(small, { ...holes, faces: [[3, 5]] })).toBe(false);
    expect(isEntryShown(small, null)).toBe(false);
    expect(isEntryShown(entry(), holes)).toBe(false);
  });

  it("is counted by how grave it is, the gravest first, and named by its entries' own badge when they share one", () => {
    expect(
      toneCounts([
        entry({ tone: 'info', tag: 'Minor' }),
        entry({ tone: 'critical', tag: 'Critical' }),
        entry({ tone: 'warning', tag: 'Major' }),
        entry({ tone: 'warning', tag: 'Major' }),
      ]),
    ).toEqual([
      { tone: 'critical', label: 'Critical', count: 1 },
      { tone: 'warning', label: 'Major', count: 2 },
      { tone: 'info', label: 'Minor', count: 1 },
    ]);
    expect(
      toneCounts([
        entry({ tone: 'warning', tag: 'Watch' }),
        entry({ tone: 'warning', tag: 'Major' }),
        entry({ tone: 'success' }),
      ]),
    ).toEqual([
      { tone: 'warning', label: 'Warning', count: 2 },
      { tone: 'success', label: 'Good', count: 1 },
    ]);
  });

  it('is not counted where there is nothing to compare: one entry, or a list that grades nothing', () => {
    expect(toneCounts([entry({ tone: 'critical', tag: 'Critical' })])).toEqual([]);
    expect(toneCounts([entry(), entry(), entry()])).toEqual([]);
    expect(toneCounts([entry(), entry({ tone: 'success' }), entry()])).toEqual([]);
    expect(toneCounts([])).toEqual([]);
    expect(toneCounts([entry({ tone: 'warning' }), entry()])).toEqual([
      { tone: 'warning', label: 'Warning', count: 1 },
      { tone: 'info', label: 'Note', count: 1 },
    ]);
    expect(toneCounts([entry({ tag: 'Minor' }), entry({ tag: 'Minor' })])).toEqual([
      { tone: 'info', label: 'Minor', count: 2 },
    ]);
  });
});
