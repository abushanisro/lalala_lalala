'use client';

import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';

import { PictureViewer } from '@/components/features/manufacturing-intelligence/PictureViewer';
import { Loader2 } from '@/components/ui/icons';
import { apiClient } from '@/lib/api/client';
import type { BOMItem } from '@/lib/api/hooks/useBOMItems';
import { isPicture } from '@/lib/intake/plan';

/**
 * The part's 2D drawing in the preview, as the full page's 2D tab shows it: a picture whole (it can be enlarged and moved), a PDF in
 * the browser's own reader. The file is read through its signed link and held as its bytes (the file store forbids being framed),
 * downloaded only once someone turns to it and kept while the preview is open, so going back and forth never downloads it again.
 */
export function MiniDrawing({ item }: { item: BOMItem }) {
  const path = item.file2dPath ?? '';
  const name = (path.split('/').pop() ?? '2D drawing').replace(/^\d+_/, '');
  const { data: blob, error, isFetching, refetch } = useQuery({
    queryKey: ['bom-items', item.id, 'file-blob', '2d', path],
    queryFn: async ({ signal }) => {
      const { url } = await apiClient.get<{ url: string }>(`/bom-items/${item.id}/file-url/2d`, { timeout: 45_000, signal });
      const response = await fetch(url, { signal });
      if (!response.ok) throw new Error(`The drawing could not be read (${response.status}).`);
      return response.blob();
    },
    enabled: path !== '',
    staleTime: 5 * 60 * 1000,
    refetchOnWindowFocus: false,
  });
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!blob) { setUrl(null); return undefined; }
    const made = URL.createObjectURL(blob);
    setUrl(made);
    return () => { URL.revokeObjectURL(made); };
  }, [blob]);

  if (url) {
    return isPicture(name)
      ? <PictureViewer key={url} src={url} name={name} />
      : <iframe key={url} src={url} title={`2D drawing: ${name}`} className="h-full w-full border-0" />;
  }
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 bg-muted/30 p-6 text-center text-sm text-muted-foreground">
      {isFetching && <Loader2 className="h-5 w-5 animate-spin" />}
      <p>{error ? 'The 2D drawing could not be loaded.' : 'Reading the 2D drawing'}</p>
      {error && !isFetching && <button type="button" className="font-medium text-foreground underline-offset-2 hover:underline" onClick={() => { void refetch(); }}>Try again</button>}
    </div>
  );
}
