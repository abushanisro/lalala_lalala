import Ajv2020 from 'ajv8/dist/2020';

import { CASTING_RESULT_SCHEMA } from './casting-result-schema.generated';

export interface CastingResult {
  schema_version: 1;
  units: 'mm';
  status: 'complete' | 'partial';
  model_glb: string | null;
  parts: {
    name?: string;
    glb?: string | null;
    casting?: { cores_glb?: string | null } | null;
  }[];
  diagnostics: { worker_version: string };
}

const validate = new Ajv2020({ allErrors: true, strict: false }).compile(
  CASTING_RESULT_SCHEMA,
);

export function parseCastingResult(raw: unknown): CastingResult {
  if (!validate(raw)) {
    const first = (validate.errors ?? [])
      .slice(0, 3)
      .map((e) => `${e.instancePath || '/'} ${e.message}`);
    throw new Error(
      `the casting worker answered outside its result contract: ${first.join('; ')}`,
    );
  }
  return raw as unknown as CastingResult;
}
