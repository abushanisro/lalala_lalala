import { describe, expect, it } from 'vitest';

import { DEFAULT_FACTORY, defaultFactoryOf } from '@/lib/scenario/default-factory';

describe('the Digital Factory a part is costed in until one is saved', () => {
  it('is India, as the New page starts a new job, unless the deployment names another', () => {
    expect(DEFAULT_FACTORY).toBe(
      defaultFactoryOf(process.env.NEXT_PUBLIC_DEFAULT_FACTORY ?? 'India'),
    );
    expect(defaultFactoryOf('India')).toBe('India');
    expect(defaultFactoryOf(' Germany ')).toBe('Germany');
  });

  it('is India when the deployment asks for the place each time, or names none', () => {
    expect(defaultFactoryOf('ask')).toBe('India');
    expect(defaultFactoryOf('')).toBe('India');
  });
});
