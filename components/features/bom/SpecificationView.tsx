'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import {
  ArrowLeft,
  ExternalLink,
  FileText,
  Loader2,
  Upload,
} from '@/components/ui/icons';
import { bomItemsApi } from '@/lib/api/bom-items';
import { apiClient } from '@/lib/api/client';
import type { BOMItem } from '@/lib/api/hooks/useBOMItems';

export function useSpecificationDocument(itemId: string) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<'upload' | 'open' | null>(null);
  const attach = async (file: File) => {
    setBusy('upload');
    try {
      const form = new FormData();
      form.append('file2d', file);
      await apiClient.uploadFiles(`/bom-items/${itemId}/files`, form);
      await queryClient.invalidateQueries({ queryKey: ['bom-items'] });
      toast.success('Document attached to the specification');
    } catch (error) {
      toast.error(
        `The document could not be attached: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      setBusy(null);
    }
  };
  const open = async () => {
    setBusy('open');
    try {
      const { url } = await bomItemsApi.getFileUrl(itemId, '2d');
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch (error) {
      toast.error(
        `The document could not be opened: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      setBusy(null);
    }
  };
  return { busy, attach, open };
}

export const documentNameOf = (file2dPath: string | null | undefined): string | null =>
  file2dPath ? (file2dPath.split('/').pop() ?? '').replace(/^\d+_/, '') : null;

export function SpecificationView({
  item,
  onBack,
  onOpenAssembly,
}: {
  item: Pick<
    BOMItem,
    | 'id'
    | 'name'
    | 'partNumber'
    | 'quantity'
    | 'unit'
    | 'description'
    | 'file2dPath'
    | 'parentItemId'
  >;
  onBack: () => void;
  onOpenAssembly?: (() => void) | undefined;
}) {
  const input = useRef<HTMLInputElement>(null);
  const { busy, attach, open: openDocument } = useSpecificationDocument(item.id);
  const documentName = documentNameOf(item.file2dPath);

  return (
    <div className="flex h-screen flex-col" data-testid="specification-view">
      <header className="flex shrink-0 items-center gap-2 border-b bg-muted/10 px-3 py-1.5">
        <button
          onClick={onBack}
          className="shrink-0 rounded p-1.5 transition-colors hover:bg-muted"
          title="Back to BOM"
          aria-label="Back to BOM"
        >
          <ArrowLeft className="h-4 w-4" />
        </button>
        <div className="mr-2 flex min-w-0 shrink items-baseline gap-2">
          <h1 className="truncate text-sm font-semibold">{item.name}</h1>
          {item.partNumber && (
            <span className="truncate text-xs text-muted-foreground">
              {item.partNumber}
            </span>
          )}
        </div>
        <span className="shrink-0 rounded border border-border bg-muted px-2 py-0.5 text-[10px] font-semibold text-muted-foreground">
          Specification
        </span>
      </header>

      <main className="flex-1 overflow-auto p-6">
        <section className="mx-auto max-w-2xl space-y-5 rounded-lg border bg-card p-6 shadow-xs">
          <div className="flex items-start gap-3">
            <FileText
              className="mt-0.5 h-8 w-8 shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
            <div className="space-y-1.5">
              <h2 className="text-base font-semibold">
                A specification listed in the assembly
              </h2>
              <p className="text-sm text-muted-foreground">
                The CAD file names this entry but gives it no 3D body: it is a document
                the parts must meet, such as an anodizing, coating or cleaning
                requirement. It is not a part, so it has no 3D model, is not analysed and
                is not costed.
              </p>
            </div>
          </div>

          <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 text-sm">
            <dt className="text-muted-foreground">Quantity</dt>
            <dd className="tabular-nums">
              {item.quantity}
              {item.unit ? ` ${item.unit}` : ''}
            </dd>
            {item.description?.trim() && (
              <>
                <dt className="text-muted-foreground">Description</dt>
                <dd>{item.description}</dd>
              </>
            )}
            <dt className="text-muted-foreground">Listed in</dt>
            <dd>
              {item.parentItemId && onOpenAssembly ? (
                <button
                  type="button"
                  onClick={onOpenAssembly}
                  className="text-primary underline-offset-2 hover:underline"
                >
                  Open the assembly
                </button>
              ) : (
                'The BOM'
              )}
            </dd>
          </dl>

          <div className="space-y-2 border-t pt-4">
            <h3 className="text-sm font-medium">Document</h3>
            {documentName ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 truncate text-sm" title={documentName}>
                  {documentName}
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy !== null}
                  onClick={() => {
                    void openDocument();
                  }}
                >
                  {busy === 'open' ? (
                    <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
                  )}
                  Open
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy !== null}
                  onClick={() => input.current?.click()}
                >
                  Replace
                </Button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-3">
                <p className="text-sm text-muted-foreground">
                  No document yet. Attach the specification&apos;s PDF to keep it with
                  this entry.
                </p>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy !== null}
                  onClick={() => input.current?.click()}
                >
                  {busy === 'upload' ? (
                    <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Upload className="mr-1.5 h-3.5 w-3.5" />
                  )}
                  Attach PDF
                </Button>
              </div>
            )}
            <input
              ref={input}
              type="file"
              accept="application/pdf,.pdf"
              className="hidden"
              aria-label="Specification document"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) void attach(file);
              }}
            />
          </div>
        </section>
      </main>
    </div>
  );
}
