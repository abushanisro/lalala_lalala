import { describe, expect, it } from 'vitest';
import { operationDisplayName } from '@/lib/costing/operation-display-name';

describe('operationDisplayName', () => {
  it('shows the facing of a turned part as Facing', () =>
    expect(operationDisplayName('End Machining')).toBe('Facing'));
  it('leaves every other name as it is', () =>
    expect(operationDisplayName('Rough Turning')).toBe('Rough Turning'));
  it('passes an absent name through', () =>
    expect(operationDisplayName(null)).toBeNull());
});
