import { useMemo } from 'react';

import {
  useNcPrograms,
  useNcSetups,
  useNcSetupToolpaths,
  useNcToolpath,
  useNcToolpaths,
} from '@/lib/api/hooks/useNcPrograms';
import {
  hasModelMillPlan,
  setupsFollow,
  type CamSetupPlan,
  type Toolpath,
} from '@/lib/cam/nc-programs';
import {
  lineToolpath,
  locateOperations,
  type LineCamOperation,
  type LocatedOperation,
} from '@/lib/cam/operation-playback';

export interface LineCam {
  located: (LocatedOperation | null)[];
  locating: boolean;
  toolpath: Toolpath | null;
  reading: boolean;
  error: unknown;
  cannotPlay: boolean;
}

export function useLineCam(
  itemId: string,
  rows: readonly LineCamOperation[],
  route: {
    machines: readonly { label: string }[] | null | undefined;
    plan: CamSetupPlan | null | undefined;
  },
  play: boolean,
): LineCam {
  const programs = useNcPrograms(itemId);
  const every = programs.data;
  const kept = useMemo(() => every?.filter((p) => p.kind !== 'wire'), [every]);
  const inSetups = rows.some((r) => r.setup !== undefined);
  const follows = setupsFollow(kept, route.machines, route.plan);
  const setups = useNcSetups(itemId, follows, inSetups && hasModelMillPlan(kept));
  const located = useMemo(
    () => locateOperations(rows, setups.data?.setups, every),
    [rows, setups.data, every],
  );

  const setupIds = useMemo(
    () => (setups.data?.setups ?? []).map((s) => s.id),
    [setups.data],
  );
  const wantsSetups = play && located.some((l) => l?.of === 'setup');
  const programIds = useMemo(
    () => [
      ...new Set(located.flatMap((l) => (l?.of === 'program' ? [l.programId] : []))),
    ],
    [located],
  );
  const setupPaths = useNcSetupToolpaths(itemId, wantsSetups ? setupIds : [], follows);
  const single = play && programIds.length === 1 ? (programIds[0] ?? null) : null;
  const onePath = useNcToolpath(itemId, single);
  const manyPaths = useNcToolpaths(
    itemId,
    play && programIds.length > 1 ? programIds : [],
  );
  const programData = useMemo(
    () => (single ? (onePath.data ? [onePath.data] : undefined) : manyPaths.data),
    [single, onePath.data, manyPaths.data],
  );
  const programLoading = single ? onePath.isLoading : manyPaths.isLoading;
  const programError = single ? onePath.error : manyPaths.error;
  const toolpath = useMemo(() => {
    if (!play) return null;
    const pathOf = new Map<string, Toolpath>();
    setupIds.forEach((id, i) => {
      const tp = setupPaths.data?.[i];
      if (tp) pathOf.set(id, tp);
    });
    programIds.forEach((id, i) => {
      const tp = programData?.[i];
      if (tp) pathOf.set(id, tp);
    });
    const order = [...setupIds, ...programIds];
    const parts = order.flatMap((id) => {
      const tp = pathOf.get(id);
      const operations = located.flatMap((l, row) =>
        l?.programId === id ? [{ index: l.index, row }] : [],
      );
      return tp && operations.length > 0 ? [{ toolpath: tp, operations }] : [];
    });
    return lineToolpath(
      parts,
      rows.map((r) => r.name),
    );
  }, [play, setupIds, programIds, setupPaths.data, programData, located, rows]);

  const wanted = (wantsSetups ? 1 : 0) + (play && programIds.length > 0 ? 1 : 0);
  const read =
    (wantsSetups && setupPaths.data ? 1 : 0) +
    (play && programIds.length > 0 && programData ? 1 : 0);
  return {
    located,
    locating: programs.isLoading || (inSetups && setups.isLoading),
    toolpath,
    reading: play && (setupPaths.isLoading || programLoading),
    error: setupPaths.error ?? programError ?? setups.error ?? null,
    cannotPlay: play && wanted > 0 && read === wanted && toolpath === null,
  };
}
