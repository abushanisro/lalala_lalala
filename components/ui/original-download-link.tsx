'use client';

import { apiClient } from '@/lib/api/client';

import type { AnchorHTMLAttributes, MouseEvent, ReactNode } from 'react';

type OriginalDownloadLinkProps = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href' | 'download' | 'onClick'> & {
  fileUrl: string;
  bomItemId?: string | undefined;
  children: ReactNode;
};

/**
 * A download link for the file as it was uploaded. A part's shown model can be the mesh made from a STEP file, so with a part id the
 * original's own link is fetched; without one (or if that fails) the shown file is downloaded. Every other anchor attribute (the
 * class a `Button asChild` passes on, among them) goes to the link.
 */
export function OriginalDownloadLink({ fileUrl, bomItemId, children, ...anchor }: OriginalDownloadLinkProps) {
  const onClick = async (e: MouseEvent<HTMLAnchorElement>) => {
    if (!bomItemId) return;
    e.preventDefault();
    try {
      const { url } = await apiClient.get<{ url: string }>(`/bom-items/${bomItemId}/file-url/original`);
      window.location.assign(url);
    } catch {
      window.location.assign(fileUrl);
    }
  };
  return <a {...anchor} href={fileUrl} download onClick={(e) => { void onClick(e); }}>{children}</a>;
}
