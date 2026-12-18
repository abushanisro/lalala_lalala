'use client';

import { Button } from '@/components/ui/button';
import { Loader2, RefreshCw } from '@/components/ui/icons';
import { useReanalyzeBOMItem } from '@/lib/api/hooks/useBOMItems';

export function ReanalyzeButton({
  bomItemId,
  className,
}: {
  bomItemId: string;
  className?: string;
}) {
  const reanalyze = useReanalyzeBOMItem(bomItemId);
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className={className}
      disabled={reanalyze.isPending}
      onClick={() => {
        reanalyze.mutate();
      }}
    >
      {reanalyze.isPending ? (
        <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
      ) : (
        <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
      )}
      {reanalyze.isPending ? 'Re-running analysis…' : 'Reanalyze'}
    </Button>
  );
}
