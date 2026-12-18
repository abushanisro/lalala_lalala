import { CORE_SCHEMA, load, mergeTag } from 'js-yaml';

export function loadYaml(text: string): unknown {
  return load(text, { schema: CORE_SCHEMA.withTags(mergeTag) });
}
