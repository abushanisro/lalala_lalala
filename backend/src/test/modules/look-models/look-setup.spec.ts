import { LookSetupController } from '../../../modules/look-models/look-models.controller';
import { imageTo3dFrom } from '../../../modules/look-models/look-models.module';

import type { ConfigService } from '@nestjs/config';

const config = (env: Record<string, string>): ConfigService => ({ get: (key: string) => env[key] }) as unknown as ConfigService;
const setup = (env: Record<string, string>): { enabled: boolean } => new LookSetupController(imageTo3dFrom(config(env))).setup();

describe('whether a 3D model generator is set up on this server', () => {
  it('is, when the look engine has an address and its key', () => {
    expect(setup({ LOOK_ENGINE_URL: 'http://127.0.0.1:8300', LOOK_ENGINE_API_KEY: 'k' })).toEqual({ enabled: true });
    expect(setup({ LOOK_ENGINE_URL: 'http://a:8300, http://b:8300', LOOK_ENGINE_API_KEY: 'k' })).toEqual({ enabled: true });
  });

  it('is not with no address, with no key, or with every AI feature switched off', () => {
    expect(setup({})).toEqual({ enabled: false });
    expect(setup({ LOOK_ENGINE_URL: ' , ', LOOK_ENGINE_API_KEY: 'k' })).toEqual({ enabled: false });
    expect(setup({ LOOK_ENGINE_URL: 'http://127.0.0.1:8300' })).toEqual({ enabled: false });
    expect(setup({ LOOK_ENGINE_URL: 'http://127.0.0.1:8300', LOOK_ENGINE_API_KEY: 'k', AI_DISABLED: 'true' })).toEqual({ enabled: false });
  });
});
