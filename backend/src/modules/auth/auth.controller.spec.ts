import { AccessService } from '../../common/authz/access.service';
import type { DatabaseService } from '../../common/database/database.service';
import { AuthController } from './auth.controller';

/** The database as the caller sees it: their own active memberships, and whether they are a platform admin. */
function database(roles: string[], platformAdmin: boolean): DatabaseService {
  const query: any = {
    select: () => query,
    eq: () => query,
    then: (resolve: (v: unknown) => unknown) => resolve({ data: roles.map((role) => ({ role })), error: null }),
  };
  return { getUserClient: () => ({ from: () => query, rpc: async () => ({ data: platformAdmin, error: null }) }) } as unknown as DatabaseService;
}

describe('AuthController', () => {
  it('returns the id, email, organization role and platform-admin flag of the authorised user, nothing else', async () => {
    const controller = new AuthController(new AccessService(database(['admin'], false)), {} as never, {} as never);
    await expect(controller.me({ id: 'u1', email: 'a@x.com', role: 'authenticated', secret: 'x' }, 'token')).resolves.toEqual({
      id: 'u1',
      email: 'a@x.com',
      organizationRole: 'admin',
      platformAdmin: false,
      singleOrganization: false,
    });
  });

  it('tells the app when the installation serves one organization, so it offers no way to create or delete one', async () => {
    process.env.SINGLE_ORGANIZATION_ID = '22222222-2222-4222-8222-222222222222';
    try {
      const controller = new AuthController(new AccessService(database(['member'], false)), {} as never, {} as never);
      await expect(controller.me({ id: 'u1', email: 'a@x.com' }, 't')).resolves.toMatchObject({ organizationRole: 'member', singleOrganization: true });
    } finally {
      delete process.env.SINGLE_ORGANIZATION_ID;
    }
  });

  it('reports the lowest role across memberships, and no role without one', async () => {
    await expect(new AuthController(new AccessService(database(['owner', 'viewer'], true)), {} as never, {} as never).me({ id: 'u1', email: 'a@x.com' }, 't'))
      .resolves.toMatchObject({ organizationRole: 'viewer', platformAdmin: true });
    await expect(new AuthController(new AccessService(database([], false)), {} as never, {} as never).me({ id: 'u1', email: 'a@x.com' }, 't'))
      .resolves.toMatchObject({ organizationRole: null });
  });
});
