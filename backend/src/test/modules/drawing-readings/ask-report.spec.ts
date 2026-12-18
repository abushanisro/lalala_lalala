import {
  MAX_REPORT_SECTIONS,
  reportFrom,
} from '../../../modules/drawing-readings/ask-report';

describe('reportFrom', () => {
  const good = {
    title: 'Tooling and fixtures',
    sections: [
      {
        heading: 'Flange',
        paragraphs: ['Held in soft jaws on the bore.'],
        table: {
          columns: ['Item', 'Approx. cost'],
          rows: [
            ['Soft jaws', '200 to 400 USD (Vise guide)'],
            ['', ''],
          ],
        },
      },
      { heading: 'Notes', paragraphs: [] },
    ],
    sources: [
      { title: 'Vise guide', url: 'https://example.com/jaws' },
      { title: 'bad', url: 'javascript:alert(1)' },
      { title: 'http', url: 'http://example.com' },
    ],
  };

  it('keeps what the page shows, drops empty rows and non-https sources', () => {
    const report = reportFrom(good)!;
    expect(report.title).toBe('Tooling and fixtures');
    expect(report.sections[0]!.table!.rows).toEqual([
      ['Soft jaws', '200 to 400 USD (Vise guide)'],
    ]);
    expect(report.sections[1]).toEqual({ heading: 'Notes', paragraphs: [] });
    expect(report.sources).toEqual([
      { title: 'Vise guide', url: 'https://example.com/jaws' },
    ]);
  });

  it('is null when there is nothing to show, and ignores what is not a report', () => {
    expect(reportFrom(null)).toBeNull();
    expect(reportFrom('x')).toBeNull();
    expect(reportFrom({ title: 'T', sections: [] })).toBeNull();
    expect(
      reportFrom({ title: 'T', sections: [{ heading: '', paragraphs: [''] }] }),
    ).toBeNull();
  });

  it('cuts length and counts to its limits and names an untitled report', () => {
    const many = Array.from({ length: 30 }, (_, i) => ({
      heading: `S${i}`,
      paragraphs: ['p'.repeat(5000)],
    }));
    const report = reportFrom({ sections: many })!;
    expect(report.title).toBe('Report');
    expect(report.sections).toHaveLength(MAX_REPORT_SECTIONS);
    expect(report.sections[0]!.paragraphs[0]).toHaveLength(1200);
  });

  it('keeps markup as plain text: it is only ever drawn as text', () => {
    expect(
      reportFrom({
        title: '<img src=x onerror=alert(1)>',
        sections: [{ heading: 'h', paragraphs: ['<script>x</script>'] }],
      })!.title,
    ).toBe('<img src=x onerror=alert(1)>');
  });
});
