import { apiClient } from '@/lib/api/client';

export type PullAxis = 'x' | 'y' | 'z';

export interface PlasticPullDirection {
  axis: PullAxis | null;
  declaredAxis: PullAxis | null;
  reason: string | null;
  setBy: string | null;
  setAt: string | null;
  status: 'automatic' | 'in_force' | 'needs_confirmation';
  notice: string | null;
}

export const plasticPullDirectionApi = {
  get(bomItemId: string): Promise<PlasticPullDirection> {
    return apiClient.get<PlasticPullDirection>(
      `/bom-items/${encodeURIComponent(bomItemId)}/pull-direction`,
    );
  },
  set(
    bomItemId: string,
    body: { axis: PullAxis; reason: string },
  ): Promise<{ pullDirection: PlasticPullDirection }> {
    return apiClient.put(
      `/bom-items/${encodeURIComponent(bomItemId)}/pull-direction`,
      body,
    );
  },
  clear(bomItemId: string): Promise<{ pullDirection: PlasticPullDirection }> {
    return apiClient.delete(`/bom-items/${encodeURIComponent(bomItemId)}/pull-direction`);
  },
};
