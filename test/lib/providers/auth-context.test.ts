import { describe, expect, it } from 'vitest';

import { isOrganizationAdmin, isSingleOrganization } from '@/lib/providers/auth-context';

// The Exchange Rates card shows its edit control only to those the API lets change budget rates (@OrgRole('admin')).
describe('isOrganizationAdmin', () => {
  it('is true for an admin and the owner only', () => {
    expect(isOrganizationAdmin({ id: 'u', organizationRole: 'admin' })).toBe(true);
    expect(isOrganizationAdmin({ id: 'u', organizationRole: 'owner' })).toBe(true);
    for (const organizationRole of ['member', 'viewer', null, undefined] as const) {
      expect(isOrganizationAdmin({ id: 'u', organizationRole })).toBe(false);
    }
    expect(isOrganizationAdmin(null)).toBe(false);
  });

  it('does not treat a platform administrator as an organization admin', () => {
    expect(isOrganizationAdmin({ id: 'u', organizationRole: 'member', platformAdmin: true })).toBe(false);
  });
});

// On one customer's own server the organization is given: Settings leaves out "New organization", "Invite member" and "Delete
// organization" (the API refuses to create or delete one there).
describe('isSingleOrganization', () => {
  it('is true only when the API said so', () => {
    expect(isSingleOrganization({ id: 'u', singleOrganization: true })).toBe(true);
    expect(isSingleOrganization({ id: 'u', singleOrganization: false })).toBe(false);
  });

  it('is false when the API does not report it, or nobody is signed in: the controls stay as they are', () => {
    expect(isSingleOrganization({ id: 'u' })).toBe(false);
    expect(isSingleOrganization({ id: 'u', organizationRole: 'owner', platformAdmin: true })).toBe(false);
    expect(isSingleOrganization(null)).toBe(false);
    expect(isSingleOrganization(undefined)).toBe(false);
  });
});
