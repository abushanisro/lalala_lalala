import type { PlasticDfmView } from '@/lib/api/hooks/useBOMItems';

const SUPERSEDED_WARNING_PREFIXES = [
  'dfm_im_draft_',
  'dfm_im_thin_wall_',
  'dfm_im_wall_min_',
  'dfm_im_wall_max_',
  'dfm_im_pass_',
] as const;
const SUPERSEDED_CHECK_IDS = [
  'check_im_draft',
  'check_im_wall_range',
  'check_im_thin_zones',
] as const;

export const isSupersededPlasticWarning = (w: { id: string }): boolean =>
  SUPERSEDED_WARNING_PREFIXES.some((p) => w.id.startsWith(p));
export const isSupersededPlasticCheck = (c: { id: string }): boolean =>
  (SUPERSEDED_CHECK_IDS as readonly string[]).includes(c.id);

export function plasticDfmReadiness(view: PlasticDfmView | undefined): {
  critical: boolean;
  flags: string[];
} {
  const findings = view?.status === 'ok' ? (view.result?.findings ?? []) : [];
  return {
    critical: findings.some((f) => f.severity === 'Critical'),
    flags: findings
      .filter((f) => f.severity === 'Critical' || f.severity === 'Major')
      .map((f) => f.label),
  };
}
