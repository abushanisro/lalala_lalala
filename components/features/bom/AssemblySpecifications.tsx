'use client';

import { useRef, useState } from 'react';

import {
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FileText,
  Loader2,
  Upload,
} from '@/components/ui/icons';
import type { BOMItem } from '@/lib/api/hooks/useBOMItems';

import { documentNameOf, useSpecificationDocument } from './SpecificationView';

export function AssemblySpecifications({
  specs,
  onOpenSpecification,
}: {
  specs: readonly Pick<BOMItem, 'id' | 'name' | 'partNumber' | 'file2dPath'>[];
  onOpenSpecification: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  if (specs.length === 0) return null;
  return (
    <section
      aria-label="Specifications"
      className="rounded-md border bg-background/90 p-1 text-xs shadow-sm backdrop-blur"
      data-testid="assembly-specifications"
    >
      <button
        type="button"
        onClick={() => {
          setOpen((was) => !was);
        }}
        aria-expanded={open}
        className="flex w-full items-center gap-1.5 rounded px-1 py-1 text-left hover:bg-accent"
      >
        {open ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0" />
        )}
        <FileText
          className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
          aria-hidden="true"
        />
        <span className="font-medium">Specifications</span>
        <span className="tabular-nums text-muted-foreground">{specs.length}</span>
      </button>
      {open && (
        <ul className="mt-0.5 space-y-0.5">
          {specs.map((spec) => (
            <SpecificationRow
              key={spec.id}
              spec={spec}
              onOpen={() => {
                onOpenSpecification(spec.id);
              }}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function SpecificationRow({
  spec,
  onOpen,
}: {
  spec: Pick<BOMItem, 'id' | 'name' | 'partNumber' | 'file2dPath'>;
  onOpen: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const { busy, attach, open } = useSpecificationDocument(spec.id);
  const documentName = documentNameOf(spec.file2dPath);
  return (
    <li className="flex items-center gap-1 rounded px-1 py-0.5 hover:bg-accent">
      <button
        type="button"
        onClick={onOpen}
        className="min-w-0 flex-1 truncate pl-5 text-left"
        title={`${spec.name}: open its page`}
      >
        {spec.name}
      </button>
      {documentName ? (
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => {
            void open();
          }}
          className="flex shrink-0 items-center gap-1 rounded px-1 text-primary hover:underline disabled:opacity-50"
          title={`Open ${documentName}`}
        >
          {busy === 'open' ? (
            <Loader2 className="h-3 w-3 animate-spin" />
          ) : (
            <ExternalLink className="h-3 w-3" />
          )}{' '}
          PDF
        </button>
      ) : (
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => input.current?.click()}
          className="flex shrink-0 items-center gap-1 rounded px-1 text-muted-foreground hover:text-foreground disabled:opacity-50"
          title="Attach the specification's PDF"
        >
          {busy === 'upload' ? (
            <Loader2 className="h-3 w-3 animate-spin" />
          ) : (
            <Upload className="h-3 w-3" />
          )}{' '}
          Attach
        </button>
      )}
      <input
        ref={input}
        type="file"
        accept="application/pdf,.pdf"
        className="hidden"
        aria-label={`Document of ${spec.name}`}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void attach(file);
        }}
      />
    </li>
  );
}
