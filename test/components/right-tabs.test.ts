import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { RightTabs } from '@/components/features/manufacturing-intelligence/RightTabs';

const TABS = [
  { key: 'cost', label: 'Cost' },
  { key: 'cam', label: 'Drawing' },
  { key: 'detail', label: 'Detail' },
] as const;
const html = (value: (typeof TABS)[number]['key']) =>
  renderToStaticMarkup(
    createElement(
      RightTabs,
      { tabs: TABS, value, onChange: () => undefined },
      createElement('p', null, 'the panel'),
    ),
  );
const tabTag = (markup: string, label: string) =>
  /<button[^>]*>$/.exec(markup.slice(0, markup.indexOf(`>${label}</button>`) + 1))?.[0] ??
  '';
const attr = (tag: string, name: string) =>
  new RegExp(` ${name}="([^"]*)"`).exec(tag)?.[1];

describe('the right-hand tabs of the Manufacturing Intelligence page, as a tab list', () => {
  it('is a named tab list whose tabs say which one is selected', () => {
    const markup = html('cam');
    expect(markup).toContain('role="tablist"');
    expect(markup).toContain('aria-label="Part panels"');
    expect(attr(tabTag(markup, 'Drawing'), 'role')).toBe('tab');
    expect(attr(tabTag(markup, 'Drawing'), 'aria-selected')).toBe('true');
    expect(attr(tabTag(markup, 'Cost'), 'aria-selected')).toBe('false');
    expect(attr(tabTag(markup, 'Detail'), 'aria-selected')).toBe('false');
  });

  it('names the panel by the selected tab, and the tab points at its panel', () => {
    const markup = html('cost');
    const panel = /<div[^>]*role="tabpanel"[^>]*>/.exec(markup)?.[0] ?? '';
    const tab = tabTag(markup, 'Cost');
    expect(attr(panel, 'aria-labelledby')).toBe(attr(tab, 'id'));
    expect(attr(tab, 'aria-controls')).toBe(attr(panel, 'id'));
    expect(markup).toContain('<p>the panel</p>');
  });
});
