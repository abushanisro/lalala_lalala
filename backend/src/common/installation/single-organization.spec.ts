import { singleOrganizationId } from './single-organization';

const ORG = '22222222-2222-4222-8222-222222222222';

describe('singleOrganizationId', () => {
  it('is null where the setting is unset or blank: any number of organizations may exist', () => {
    expect(singleOrganizationId({})).toBeNull();
    expect(singleOrganizationId({ SINGLE_ORGANIZATION_ID: '' })).toBeNull();
    expect(singleOrganizationId({ SINGLE_ORGANIZATION_ID: '   ' })).toBeNull();
  });

  it('is the organization the installation serves, without stray spaces from an env file', () => {
    expect(singleOrganizationId({ SINGLE_ORGANIZATION_ID: ` ${ORG} ` })).toBe(ORG);
  });

  it('reads the process environment by default', () => {
    process.env.SINGLE_ORGANIZATION_ID = ORG;
    try {
      expect(singleOrganizationId()).toBe(ORG);
    } finally {
      delete process.env.SINGLE_ORGANIZATION_ID;
    }
    expect(singleOrganizationId()).toBeNull();
  });
});
