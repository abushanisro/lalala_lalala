import { readFileSync } from 'node:fs';

import { CASTING_RESULT_SCHEMA } from './casting-result-schema.generated';

describe('casting result schema copy', () => {
  it('equals casting-worker/result.schema.json', () => {
    const source = JSON.parse(
      readFileSync(
        require.resolve('../../../../casting-worker/result.schema.json'),
        'utf8',
      ),
    );
    expect(CASTING_RESULT_SCHEMA).toEqual(source);
  });
});
