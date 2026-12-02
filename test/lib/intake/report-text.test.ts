import { describe, expect, it } from 'vitest'

import { reportFileName, reportToMarkdown } from '@/lib/intake/report-text'

const report = {
  title: 'Tooling & fixtures: Flange #1',
  sections: [{ heading: 'Flange', paragraphs: ['Held in soft jaws.'], table: { columns: ['Item', 'Cost'], rows: [['Soft jaws | set', '200 to 400 USD'], ['Gauge']] } }],
  sources: [{ title: 'Vise guide', url: 'https://example.com/jaws' }],
}

describe('report text', () => {
  it('writes headings, paragraphs, a table with escaped pipes and short rows padded, and sources', () => {
    expect(reportToMarkdown(report)).toBe([
      '# Tooling & fixtures: Flange #1', '', '## Flange', '', 'Held in soft jaws.', '',
      '| Item | Cost |', '| --- | --- |', '| Soft jaws \\| set | 200 to 400 USD |', '| Gauge |  |', '',
      '## Sources', '- [Vise guide](https://example.com/jaws)', '',
    ].join('\n'))
  })

  it('names the download from the title, safely', () => {
    expect(reportFileName(report)).toBe('tooling-fixtures-flange-1.md')
    expect(reportFileName({ ...report, title: '../../etc/passwd!!' })).toBe('etc-passwd.md')
    expect(reportFileName({ ...report, title: '???' })).toBe('report.md')
  })
})
