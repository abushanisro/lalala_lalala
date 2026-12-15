import { DEFAULT_CAD_ENGINE_URL } from '../common/engine-urls';
import { trustProxySetting } from '../common/client-ip';
import { plainToClass } from 'class-transformer';
import { IsString, IsNumber, IsInt, IsOptional, IsUUID, ValidateIf, validateSync, IsEnum, MinLength, IsIn, Min, Max, Matches } from 'class-validator';

enum Environment {
  Development = 'development',
  Production = 'production',
  Test = 'test',
}

class EnvironmentVariables {
  @IsEnum(Environment)
  @IsOptional()
  NODE_ENV: Environment = Environment.Development;

  // Which deployment this is. It names the environment in logs and on /api/health/live, and gates what may run
  // against it: the data-creating e2e suites refuse to start unless this is 'local' or 'stage'. A production process
  // must say 'stage' or 'prd' (never the default 'local'), so a misconfigured deploy fails at boot, not after a release.
  @IsString()
  @IsOptional()
  @IsIn(['local', 'stage', 'prd'])
  APP_ENV: string = 'local';

  // True only when the API is reachable solely through a Cloudflare Tunnel: it then takes the client address from
  // CF-Connecting-IP (see common/client-ip.ts). Never enable it on a server that is directly reachable.
  @IsString()
  @IsOptional()
  @IsIn(['true', 'false'])
  TRUST_CLOUDFLARE_HEADERS: string = 'false';

  // Shared with the Next.js BFF, which signs the client address it forwards with it (common/client-ip.ts). Required in
  // production: without it every browser user would be counted under the frontend container's address.
  @IsString()
  @IsOptional()
  @MinLength(32)
  BFF_FORWARD_SECRET?: string;

  // Express "trust proxy": a hop count (default 0: X-Forwarded-For is ignored) or proxy addresses/subnets; never "true".
  @IsString()
  @IsOptional()
  TRUST_PROXY: string = '0';

  @IsNumber()
  @IsOptional()
  PORT: number = 4000;

  // Data: a PostgREST in front of plain Postgres, with tokens this backend signs itself.
  @IsString()
  POSTGREST_URL!: string;

  // The ONE secret PostgREST trusts (its jwt-secret); at least 32 characters. Never shared with the browser.
  @IsString()
  @MinLength(32)
  DB_JWT_SECRET!: string;

  // Files: an S3-compatible bucket (AWS S3, Cloudflare R2, MinIO, SeaweedFS).
  @IsString()
  S3_BUCKET!: string;

  @IsString()
  S3_REGION!: string;

  @IsString()
  S3_ACCESS_KEY_ID!: string;

  @IsString()
  S3_SECRET_ACCESS_KEY!: string;

  // Only for S3-compatible services (R2, MinIO, SeaweedFS); empty for AWS.
  @IsString()
  @IsOptional()
  S3_ENDPOINT?: string;

  @IsString()
  @IsOptional()
  S3_FORCE_PATH_STYLE?: string;

  // Sign-in: Auth0. The backend verifies Auth0 access tokens itself (RS256, issuer, audience).
  @IsString()
  AUTH0_DOMAIN!: string;

  @IsString()
  AUTH0_AUDIENCE!: string;

  // The app's Auth0 client id (the same value as the frontend's AUTH0_CLIENT_ID): the audience of its ID tokens. With it, a new sign-in
  // restarts the inactivity clock of its Auth0 session (POST /auth/sign-ins); without it, a sign-in that reuses an Auth0 session
  // left idle is refused once and the person signs in twice.
  @IsOptional()
  @IsString()
  AUTH0_CLIENT_ID?: string;

  // Namespace of the custom claims the post-login Action adds (email, email_verified, sid, connection), e.g. https://emithran.com/
  @IsString()
  AUTH0_CLAIM_NAMESPACE!: string;

  // The Auth0 connections whose verified email may link a new login to an invited account (decision D3), comma-separated names
  // exactly as in Auth0: the company SSO connection and the database connection, e.g. emithran-auth,Username-Password-Authentication.
  // A login from any other connection is refused unless it is already linked (migration 947).
  @Matches(/^[A-Za-z0-9-]+(,[A-Za-z0-9-]+)*$/, { message: 'AUTH0_TRUSTED_CONNECTIONS must be comma-separated Auth0 connection names' })
  AUTH0_TRUSTED_CONNECTIONS!: string;

  // Seconds one "who is this, still authorised?" answer is reused per login: the longest a user removed from authorized_users keeps
  // access. 0 asks the database on every request.
  @IsInt()
  @IsOptional()
  @Min(0)
  @Max(60)
  AUTH_DECISION_CACHE_SECONDS: number = 10;

  @IsString()
  @IsOptional()
  CORS_ORIGIN: string = 'http://localhost:3000';

  @IsNumber()
  @IsOptional()
  THROTTLE_TTL: number = 60000;

  @IsNumber()
  @IsOptional()
  THROTTLE_LIMIT: number = 100;

  /** Requests one organization may make per ORG_THROTTLE_TTL ms across all routes and members (common/throttling/throttlers.ts). */
  @IsNumber()
  @IsOptional()
  @Min(1)
  ORG_THROTTLE_LIMIT: number = 3000;

  @IsNumber()
  @IsOptional()
  @Min(1000)
  ORG_THROTTLE_TTL: number = 60000;

  /** RFQ emails one organization may send per UTC day from the platform's shared sender (migration 1262); a send over it gets 429. */
  @IsInt()
  @IsOptional()
  @Min(1)
  @Max(100000)
  RFQ_EMAILS_PER_ORG_PER_DAY: number = 200;

  /** Calls per minute one caller may make, across every endpoint that spends the AI key (common/throttling/throttlers.ts). */
  @IsNumber()
  @IsOptional()
  AI_LIMIT_PER_MINUTE: number = 20;

  // AI spend (common/ai/ai-budget.service.ts, decision D6). Tokens are input (including cached) plus output, from each response's
  // usage, counted per UTC day in ai_usage_daily (migration 949). A call over a limit is refused with 429 until 00:00 UTC.
  /** Optional modules this deployment does not offer, comma separated (common/modules/optional-module.ts). Unset = all on. */
  @IsString()
  @IsOptional()
  DISABLED_MODULES?: string;

  /**
   * The process groups this deployment costs, comma separated as Master Data names them ("Machining,Forging"). Unset = every group
   * with a cost model. A part of any other group is not costed (bom-items/costing/shared/core/offered-process-groups.ts).
   */
  @IsString()
  @IsOptional()
  PROCESS_GROUPS?: string;

  /**
   * How often one login may be refused in a minute (401 or 403) before further attempts with it are answered 429 without any
   * verification or database work (common/guards/refused-sign-ins.ts). Default 30.
   */
  @IsInt()
  @IsOptional()
  @Min(1)
  AUTH_REFUSED_LIMIT_PER_MINUTE?: number;

  /**
   * The one organization an installation for a single customer serves (common/installation/single-organization.ts): no second
   * organization can be created, that one cannot be deleted, and only its active members can sign in. Unset or blank = any number.
   */
  @ValidateIf((env: EnvironmentVariables) => env.SINGLE_ORGANIZATION_ID != null && env.SINGLE_ORGANIZATION_ID !== '')
  @IsUUID()
  SINGLE_ORGANIZATION_ID?: string;

  /** Kill switch: 'true' refuses every AI call with 503, at once, without a deploy of code. */
  @IsString()
  @IsOptional()
  @IsIn(['true', 'false'])
  AI_DISABLED: string = 'false';

  /**
   * Whether a file (a drawing as a PDF, a picture) may be sent to the AI service. 'false': no request that carries one leaves this
   * server, whatever feature makes it; the AI then works from text only (part names, measurements, questions). An installation on a
   * customer's own server sets 'false' until the customer has authorized sending their drawings (docker-compose.onprem.yml).
   */
  @IsString()
  @IsOptional()
  @IsIn(['true', 'false'])
  AI_SEND_FILES: string = 'true';

  /** Tokens one user may spend per UTC day, across every organization and AI feature. */
  @IsNumber()
  @IsOptional()
  @Min(0)
  AI_USER_DAILY_TOKENS: number = 2_000_000;

  /** Tokens one organization may spend per UTC day, all its members together. */
  @IsNumber()
  @IsOptional()
  @Min(0)
  AI_ORG_DAILY_TOKENS: number = 20_000_000;

  /** Tokens the whole deployment may spend per UTC day (keep it under the Anthropic workspace spend limit). A warning is logged at 80%. */
  @IsNumber()
  @IsOptional()
  @Min(0)
  AI_GLOBAL_DAILY_TOKENS: number = 50_000_000;

  /** AI requests (copilot streams, drawing extraction, VAVE analyses) one user may have running at once, per backend instance. */
  @IsNumber()
  @IsOptional()
  @Min(1)
  AI_MAX_CONCURRENT_PER_USER: number = 2;

  // The Anthropic account's own spend and usage, shown in the EMITHRAN AI bar (common/ai/ai-account.service.ts).
  /** An Admin API key of the Anthropic organization (sk-ant-admin...). It reads the usage and cost reports; models are not called with it. Unset = no account figures. */
  @IsString()
  @IsOptional()
  ANTHROPIC_ADMIN_API_KEY?: string;

  /** The account's monthly spend limit in USD, as set in the Claude Console. Used only when Anthropic does not report the limit itself. */
  @IsNumber()
  @IsOptional()
  @Min(0)
  ANTHROPIC_MONTHLY_SPEND_LIMIT_USD?: number;

  /**
   * What the deployment may spend on AI in a UTC calendar month, in US dollars, before it stops calling the model (429 until the 1st).
   * Unset or 0: 90% of the account's monthly limit (the one Anthropic reports, else ANTHROPIC_MONTHLY_SPEND_LIMIT_USD), so the app
   * stops with a message before Anthropic refuses every customer mid-request. With neither known there is no monthly budget.
   */
  @IsNumber()
  @IsOptional()
  @Min(0)
  AI_MONTHLY_BUDGET_USD?: number;

  @IsString()
  @IsOptional()
  @IsIn(['error', 'warn', 'info', 'debug', 'verbose'])
  LOG_LEVEL: string = 'info';

  @IsString()
  @IsOptional()
  CAD_ENGINE_URL: string = DEFAULT_CAD_ENGINE_URL;

  @IsString()
  @IsOptional()
  CAD_ENGINE_API_KEY: string = '';

  // The CAD upload runner (ZIP / STEP assembly upload) polls for queued uploads in this process. Set to 'off' on
  // replicas that should only serve the API.
  @IsString()
  @IsOptional()
  @IsIn(['on', 'off'])
  CAD_UPLOAD_RUNNER: string = 'on';

  // The model preview runner (modules/model-previews) prepares every stored 3D model for viewing in this process: its mesh, its
  // poster and its thumbnail. Set to 'off' on replicas that should only serve the API.
  @IsString()
  @IsOptional()
  @IsIn(['on', 'off'])
  MODEL_PREVIEW_RUNNER: string = 'on';

  // Models prepared at once by that runner. One suits a CAD engine that meshes one model at a time (MAX_CONCURRENT_ANALYSES=1).
  @IsInt()
  @Min(1)
  @Max(4)
  @IsOptional()
  MODEL_PREVIEW_CONCURRENCY: number = 1;

  // The material price runner (modules/material-prices) reads the public price indices the catalog's material prices follow
  // (World Bank, BLS) about once a day and reprices the catalog. Set to 'off' on replicas that should only serve the API, and
  // on an installation with no way out to the internet (its prices then keep their last value and say since when they are stale).
  @IsString()
  @IsOptional()
  @IsIn(['on', 'off'])
  MATERIAL_PRICE_RUNNER: string = 'on';

  // Optional BLS registration key (free, bls.gov/developers): 500 queries a day instead of the 25 an address gets without one.
  // The runner makes one query a day, so it works without.
  @IsString()
  @IsOptional()
  BLS_API_KEY?: string;

  // True-shape nesting: 'python' (cad-engine /nest) or 'rust' (the `nester` binary, docs/ASSEMBLY_CORE.md). With 'rust' an unavailable
  // binary falls back to the Python engine until the Rust nester has run in production.
  @IsString()
  @IsOptional()
  @IsIn(['python', 'rust'])
  NESTING_ENGINE: string = 'python';

  // Who analyses an uploaded CAD file: 'python' (this backend calls the Python cad-engine and creates the BOM items) or 'rust'
  // (the Rust cad-runner analyses with the C++ geometry worker; this backend only creates the BOM items). See docs/ASSEMBLY_CORE.md.
  @IsString()
  @IsOptional()
  @IsIn(['python', 'rust'])
  CAD_CORE: string = 'python';

  // The one upload limit in megabytes (see common/upload-limits.ts).
  @IsNumber()
  @IsOptional()
  @Min(1)
  @Max(500)
  MAX_UPLOAD_MB: number = 50;

  // How far (percent of the current rate) an organization's budget exchange rate may move in one change before the admin must
  // confirm it explicitly (common/exchange-rate/exchange-rate.service.ts setRate). Catches a misplaced decimal point.
  @IsNumber()
  @IsOptional()
  @Min(0.1)
  @Max(1000)
  FX_RATE_MAX_CHANGE_PERCENT: number = 10;

  // Development auth bypass opt-in. Off unless explicitly 'true': with it off, a missing or
  // invalid bearer token is a 401 in every environment. ADMIN_FALLBACK_EMAIL alone enables nothing.
  @IsString()
  @IsOptional()
  @IsIn(['true', 'false'])
  ALLOW_DEV_AUTH_BYPASS: string = 'false';

  // The 30-minute inactivity sign-out (common/session). On unless explicitly 'false': then a session is never ended for
  // inactivity and the browser shows no countdown. Auth0's own session lifetime still applies.
  @IsString()
  @IsOptional()
  @IsIn(['true', 'false'])
  SESSION_IDLE_TIMEOUT_ENABLED: string = 'true';

  @IsString()
  @IsOptional()
  ADMIN_FALLBACK_EMAIL: string = '';

  // Telemetry (OpenTelemetry). Off unless OTEL_EXPORTER_OTLP_ENDPOINT is set. src/telemetry/start.ts reads
  // these directly from process.env, before this validation runs, and disables telemetry (with a warning)
  // on a bad value instead of stopping the API: monitoring must never decide whether the product boots.
  // So they are declared here only to document the supported set, as unvalidated strings.
  // OTEL_EXPORTER_OTLP_HEADERS (the ingest credential) is read by the exporters themselves and is
  // deliberately not declared or logged here.
  @IsString()
  @IsOptional()
  OTEL_EXPORTER_OTLP_ENDPOINT?: string;

  @IsString()
  @IsOptional()
  OTEL_SERVICE_NAME?: string;

  @IsString()
  @IsOptional()
  OTEL_TRACES_SAMPLER_ARG?: string;
}

export function validate(config: Record<string, unknown>) {
  const validatedConfig = plainToClass(EnvironmentVariables, config, {
    enableImplicitConversion: true,
  });

  const errors = validateSync(validatedConfig, {
    skipMissingProperties: false,
  });

  if (errors.length > 0) {
    throw new Error(`Configuration validation error: ${errors.toString()}`);
  }

  trustProxySetting(validatedConfig.TRUST_PROXY); // throws on "true" or anything that is not a hop count or proxy list

  if (validatedConfig.NODE_ENV === Environment.Production) {
    if (!validatedConfig.BFF_FORWARD_SECRET) {
      throw new Error(
        'CONFIGURATION ERROR: BFF_FORWARD_SECRET must be set in production (at least 32 characters, the same value as the ' +
        'frontend\'s), so the API can trust the client address the BFF forwards.'
      );
    }

    if (validatedConfig.APP_ENV === 'local') {
      throw new Error(
        'CONFIGURATION ERROR: APP_ENV must be set to "stage" or "prd" when NODE_ENV=production, so the deployment ' +
        'knows which environment it is (and the e2e suites can refuse to run against prd).'
      );
    }

    if (config.CORS_ORIGIN === 'http://localhost:3000' || config.CORS_ORIGIN === '*') {
      throw new Error(
        'SECURITY ERROR: CORS_ORIGIN must be set to your production domain, not localhost or *'
      );
    }

    if (validatedConfig.ALLOW_DEV_AUTH_BYPASS === 'true') {
      throw new Error(
        'SECURITY ERROR: ALLOW_DEV_AUTH_BYPASS must not be true in production — it turns a missing or ' +
        'invalid token into a signed-in admin. Remove it from the production environment configuration.'
      );
    }

    if (validatedConfig.ADMIN_FALLBACK_EMAIL) {
      throw new Error(
        'SECURITY ERROR: ADMIN_FALLBACK_EMAIL must not be set in production — it is a ' +
        'development-only auth bypass. Remove it from the production environment configuration.'
      );
    }
  }

  return validatedConfig;
}
