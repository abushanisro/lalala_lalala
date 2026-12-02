import 'reflect-metadata';
import { validate } from '../../config/env.validation';

function baseConfig(overrides: Record<string, unknown> = {}) {
  return {
    POSTGREST_URL: 'http://rest.invalid:3000',
    DB_JWT_SECRET: 'j'.repeat(40),
    S3_BUCKET: 'emithran',
    S3_REGION: 'us-east-1',
    S3_ACCESS_KEY_ID: 'key',
    S3_SECRET_ACCESS_KEY: 'secret',
    AUTH0_DOMAIN: 'tenant.example.auth0.com',
    AUTH0_AUDIENCE: 'https://api.example.com',
    AUTH0_CLAIM_NAMESPACE: 'https://example.com/',
    AUTH0_TRUSTED_CONNECTIONS: 'company-sso,Username-Password-Authentication',
    ...overrides,
  };
}

describe('env.validation', () => {
  it('accepts a well-formed development config', () => {
    expect(() => validate(baseConfig({ NODE_ENV: 'development' }))).not.toThrow();
  });

  it('rejects CORS_ORIGIN left at the localhost default in production', () => {
    expect(() =>
      validate(baseConfig({ NODE_ENV: 'production', APP_ENV: 'prd', BFF_FORWARD_SECRET: 'x'.repeat(32), CORS_ORIGIN: 'http://localhost:3000' })),
    ).toThrow(/CORS_ORIGIN must be set/);
  });

  it('rejects CORS_ORIGIN of "*" in production', () => {
    expect(() => validate(baseConfig({ NODE_ENV: 'production', APP_ENV: 'prd', BFF_FORWARD_SECRET: 'x'.repeat(32), CORS_ORIGIN: '*' }))).toThrow(
      /CORS_ORIGIN must be set/,
    );
  });

  it('rejects ADMIN_FALLBACK_EMAIL being set in production', () => {
    expect(() =>
      validate(
        baseConfig({
          NODE_ENV: 'production', APP_ENV: 'prd', BFF_FORWARD_SECRET: 'x'.repeat(32),
          CORS_ORIGIN: 'https://app.emithran.com',
          ADMIN_FALLBACK_EMAIL: 'admin@example.com',
        }),
      ),
    ).toThrow(/ADMIN_FALLBACK_EMAIL must not be set in production/);
  });

  it('accepts ADMIN_FALLBACK_EMAIL in development', () => {
    expect(() =>
      validate(
        baseConfig({
          NODE_ENV: 'development',
          ADMIN_FALLBACK_EMAIL: 'admin@example.com',
        }),
      ),
    ).not.toThrow();
  });

  it('accepts a correctly configured production environment', () => {
    expect(() =>
      validate(
        baseConfig({
          NODE_ENV: 'production', APP_ENV: 'prd', BFF_FORWARD_SECRET: 'x'.repeat(32),
          CORS_ORIGIN: 'https://app.emithran.com',
        }),
      ),
    ).not.toThrow();
  });

  it('takes the Anthropic account settings as given, and starts when the compose file passes them empty', () => {
    expect(() => validate(baseConfig({ ANTHROPIC_ADMIN_API_KEY: '', ANTHROPIC_MONTHLY_SPEND_LIMIT_USD: '' }))).not.toThrow();
    expect(validate(baseConfig({ ANTHROPIC_ADMIN_API_KEY: 'k', ANTHROPIC_MONTHLY_SPEND_LIMIT_USD: '20' }))).toMatchObject({ ANTHROPIC_ADMIN_API_KEY: 'k', ANTHROPIC_MONTHLY_SPEND_LIMIT_USD: 20 });
    expect(() => validate(baseConfig({ ANTHROPIC_MONTHLY_SPEND_LIMIT_USD: '-5' }))).toThrow(/ANTHROPIC_MONTHLY_SPEND_LIMIT_USD/);
  });

  describe('SINGLE_ORGANIZATION_ID (an installation for one customer)', () => {
    it('is off when unset or blank, and keeps a well-formed organization id', () => {
      expect(validate(baseConfig()).SINGLE_ORGANIZATION_ID).toBeUndefined();
      expect(() => validate(baseConfig({ SINGLE_ORGANIZATION_ID: '' }))).not.toThrow();
      expect(validate(baseConfig({ SINGLE_ORGANIZATION_ID: '22222222-2222-4222-8222-222222222222' })).SINGLE_ORGANIZATION_ID).toBe(
        '22222222-2222-4222-8222-222222222222',
      );
    });

    it('refuses anything that is not an organization id, so a mistyped value stops the start instead of locking everyone out', () => {
      expect(() => validate(baseConfig({ SINGLE_ORGANIZATION_ID: 'our-organization' }))).toThrow(/SINGLE_ORGANIZATION_ID/);
      expect(() => validate(baseConfig({ SINGLE_ORGANIZATION_ID: '22222222-2222-4222-8222' }))).toThrow(/SINGLE_ORGANIZATION_ID/);
    });
  });
});
