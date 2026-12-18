import { describe, expect, it } from 'vitest';

import { reportFileName, reportToMarkdown } from '@/lib/intake/report-text';

const report = {
  title: 'Tooling & fixtures: Flange #1',
  sections: [
    {
      heading: 'Flange',
      paragraphs: ['Held in soft jaws.'],
      table: {
        columns: ['Item', 'Cost'],
        rows: [['Soft jaws | set', '200 to 400 USD'], ['Gauge']],
      },
    },
  ],
  sources: [{ title: 'Vise guide', url: 'https://example.com/jaws' }],
};

describe('report text', () => {
  it('writes headings, paragraphs, a table with escaped pipes and short rows padded, and sources', () => {
    expect(reportToMarkdown(report)).toBe(
      [
        '# Tooling & fixtures: Flange #1',
        '',
        '## Flange',
        '',
        'Held in soft jaws.',
        '',
        '| Item | Cost |',
        '| --- | --- |',
        '| Soft jaws \\| set | 200 to 400 USD |',
        '| Gauge |  |',
        '',
        '## Sources',
        '- [Vise guide](https://example.com/jaws)',
        '',
      ].join('\n'),
    );
  });

  it('keeps a table cell one cell whatever it holds: a backslash is escaped before a pipe, and a line break is a space', () => {
    const table = (value: string) =>
      reportToMarkdown({
        title: 'T',
        sections: [
          {
            heading: '',
            paragraphs: [],
            table: { columns: ['A', 'B'], rows: [[value, 'x']] },
          },
        ],
        sources: [],
      })
        .split('\n')
        .at(-2);
    expect(table('a\\|b')).toBe('| a\\\\\\|b | x |');
    expect(table('C:\\parts\\')).toBe('| C:\\\\parts\\\\ | x |');
    expect(table('two\n  lines')).toBe('| two lines | x |');
    const dividers = (line: string | undefined) =>
      (line ?? '').replace(/\\./g, '').split('|').length - 1;
    for (const value of ['a\\|b', '\\', '|', '\\\\|', 'plain'])
      expect(dividers(table(value))).toBe(3);
  });

  it('names the download from the title, safely', () => {
    expect(reportFileName(report)).toBe('tooling-fixtures-flange-1.md');
    expect(reportFileName({ ...report, title: '../../etc/passwd!!' })).toBe(
      'etc-passwd.md',
    );
    expect(reportFileName({ ...report, title: '???' })).toBe('report.md');
  });
});
