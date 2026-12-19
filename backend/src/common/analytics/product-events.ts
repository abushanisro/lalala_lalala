import { LOCATION_INFO } from '@/modules/bom-items/costing/shared/core/default-rates.constants';
import { NO_COST_FEATURE } from '@/modules/bom-items/costing/shared/core/engine-kernel';
import { costedProcessGroups } from '@/modules/bom-items/costing/shared/core/part-family-process-group';

export interface ProductEventProps {
  part_analysed: {
    bom_item_id: string;
    ready: boolean;
    cad_features: boolean;
    drawing: boolean;
    casting_analysis: boolean;
    cam_programs: boolean;
    applied_cost: boolean;
  };
  cam_generated: { bom_item_id: string; kind: string };
  route_applied: {
    bom_item_id: string;
    process_group: string;
    route: 'standard' | 'custom';
  };
  quote_produced: { bom_item_id: string; quote: 'ex_works'; location: string };
  ai_chat_used: {
    surface: 'copilot' | 'cost_studio';
    mode: string;
    bom_item_id?: string;
  };
  bom_uploaded: {
    bom_id?: string;
    project_id?: string;
    source: 'cad_pack' | 'cad_file' | 'drawing_pack';
    held: boolean;
  };
}

export type ProductEventName = keyof ProductEventProps;

export type EventValue = string | boolean;

export const OTHER = 'other';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

export function slugOf(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

const PROCESS_GROUPS = new Set([...costedProcessGroups(), NO_COST_FEATURE].map(slugOf));
const LOCATIONS = new Set(Object.keys(LOCATION_INFO).map(slugOf));

interface Schema {
  flags: readonly string[];
  enums: Partial<Record<string, ReadonlySet<string>>>;
}

const SCHEMA: Record<ProductEventName, Schema> = {
  part_analysed: {
    flags: [
      'ready',
      'cad_features',
      'drawing',
      'casting_analysis',
      'cam_programs',
      'applied_cost',
    ],
    enums: {},
  },
  cam_generated: {
    flags: [],
    enums: { kind: new Set(['mill', 'lathe', 'wire', 'mixed', 'none']) },
  },
  route_applied: {
    flags: [],
    enums: { process_group: PROCESS_GROUPS, route: new Set(['standard', 'custom']) },
  },
  quote_produced: {
    flags: [],
    enums: { quote: new Set(['ex_works']), location: LOCATIONS },
  },
  ai_chat_used: {
    flags: [],
    enums: {
      surface: new Set(['copilot', 'cost_studio']),
      mode: new Set(['ask', 'deep_dive', 'plan', 'studio']),
    },
  },
  bom_uploaded: {
    flags: ['held'],
    enums: { source: new Set(['cad_pack', 'cad_file', 'drawing_pack']) },
  },
};

export function productEventProperties<N extends ProductEventName>(
  name: N,
  props: ProductEventProps[N],
): Record<string, EventValue> {
  const schema = SCHEMA[name];
  const out: Record<string, EventValue> = {};
  for (const [key, value] of Object.entries(props as Record<string, unknown>)) {
    if (key.endsWith('_id')) {
      if (isUuid(value)) out[key] = value.toLowerCase();
      continue;
    }
    if (schema.flags.includes(key)) {
      if (typeof value === 'boolean') out[key] = value;
      continue;
    }
    const allowed = schema.enums[key];
    if (!allowed || typeof value !== 'string') continue;
    const slug = slugOf(value);
    out[key] = allowed.has(slug) ? slug : OTHER;
  }
  return out;
}
