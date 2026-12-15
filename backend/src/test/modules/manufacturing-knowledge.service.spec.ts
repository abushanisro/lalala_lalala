import { ManufacturingKnowledgeService } from '../../modules/manufacturing-knowledge/manufacturing-knowledge.service';

const USER = '11111111-2222-3333-4444-555555555555';

function fake() {
  const or = jest.fn();
  const chain: any = {
    select: () => chain, order: () => chain, eq: () => chain,
    or: (f: string) => (or(f), chain),
    then: (resolve: (r: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(resolve),
  };
  const db = { getClient: () => ({ from: () => chain }) };
  return { svc: new ManufacturingKnowledgeService(db as never), or };
}

describe('manufacturing knowledge reads', () => {
  it('limit routing rules to system rows and the caller\'s own', async () => {
    const { svc, or } = fake();
    await svc.getRoutingRules('t', undefined, USER);
    expect(or).toHaveBeenCalledWith(`is_system.eq.true,owner_id.eq.${USER}`);
  });

  it('limit feature-process mappings the same way', async () => {
    const { svc, or } = fake();
    await svc.getFeatureProcessMapping('t', undefined, USER);
    expect(or).toHaveBeenCalledWith(`is_system.eq.true,owner_id.eq.${USER}`);
  });

  it('never put a non-uuid caller id into the filter', async () => {
    const { svc, or } = fake();
    await svc.getRoutingRules('t', undefined, 'x,is_system.eq.false');
    expect(or).not.toHaveBeenCalled();
  });
});
