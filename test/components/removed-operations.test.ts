import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { RemovedOperations } from '@/components/features/manufacturing-intelligence/RemovedOperations';
import {
  isEngineLine,
  removalReason,
  removedOperationsOf,
} from '@/lib/costing/removed-operations';

describe("the operations removed from a part's cost", () => {
  it("are read from the part's scenario settings", () => {
    expect(
      removedOperationsOf({
        location: 'India',
        excludedOperations: ['Tapping', 'Reaming'],
      }),
    ).toEqual(['Tapping', 'Reaming']);
    expect(removedOperationsOf({ location: 'India' })).toEqual([]);
    expect(removedOperationsOf(null)).toEqual([]);
    expect(removedOperationsOf({ excludedOperations: ['Tapping', '', 4, null] })).toEqual(
      ['Tapping'],
    );
  });

  it('tell a line the engines wrote, whose removal must be kept, from one a person added, which is only deleted', () => {
    expect(
      isEngineLine({ notes: 'auto_fill_from_route:cnc-3axis', operation: 'Tapping' }),
    ).toBe(true);
    expect(
      isEngineLine({ notes: 'auto_fill_from_custom_route:abc', operation: 'Tapping' }),
    ).toBe(false);
    expect(isEngineLine({ notes: null, operation: 'Deburring' })).toBe(false);
    expect(isEngineLine({ notes: 'auto_fill_from_route:cnc-3axis', operation: '' })).toBe(
      false,
    );
  });

  it('give the change a reason of at least the three letters the server asks for', () => {
    expect(removalReason('Tapping', true)).toBe("Removed Tapping from the part's cost");
    expect(removalReason('Tapping', false)).toBe("Put Tapping back in the part's cost");
  });

  it('are listed with a way to put each back, and not listed when there are none', () => {
    const markup = renderToStaticMarkup(
      createElement(RemovedOperations, {
        operations: ['Tapping', 'Reaming'],
        busy: null,
        onRestore: () => undefined,
      }),
    );
    expect(markup).toContain('Removed from the cost');
    expect(markup).toContain('Tapping');
    expect(markup.match(/Restore/g)).toHaveLength(2);
    expect(markup).toContain('<span class="sr-only"> Reaming</span>');
    expect(
      renderToStaticMarkup(
        createElement(RemovedOperations, {
          operations: [],
          busy: null,
          onRestore: () => undefined,
        }),
      ),
    ).toBe('');
  });

  it('cannot be restored twice at once: every button waits while one is working', () => {
    const markup = renderToStaticMarkup(
      createElement(RemovedOperations, {
        operations: ['Tapping', 'Reaming'],
        busy: 'Tapping',
        onRestore: () => undefined,
      }),
    );
    expect(markup.match(/disabled=""/g)).toHaveLength(2);
  });
});
