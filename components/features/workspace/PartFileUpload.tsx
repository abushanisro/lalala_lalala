'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Loader2, Upload } from '@/components/ui/icons';
import { apiClient } from '@/lib/api/client';

const MAX_FILE_BYTES = 100 * 1024 * 1024;

/**
 * The two files a part is read from, as the part's own upload takes them (BOMItemDetailPanel; backend POST /bom-items/:id/files): the
 * form field each is sent in, the kinds of file it may be, and what a person calls it.
 */
export const PART_FILES = {
  model: { field: 'file3d', types: ['.stp', '.step', '.stl', '.obj', '.iges', '.igs'], name: '3D model', kinds: 'a STEP, STL, OBJ or IGES file' },
  drawing: { field: 'file2d', types: ['.pdf', '.png', '.jpg', '.jpeg'], name: 'drawing', kinds: 'a PDF, PNG or JPG file' },
} as const;
export type PartFileKind = keyof typeof PART_FILES;

/** Why a chosen file cannot be the part's model or drawing, or null when it can. */
export function partFileRefusal(kind: PartFileKind, file: { name: string; size: number }): string | null {
  const dot = file.name.lastIndexOf('.');
  const type = dot < 0 ? '' : file.name.slice(dot).toLowerCase();
  if (!(PART_FILES[kind].types as readonly string[]).includes(type)) return `Choose ${PART_FILES[kind].kinds}.`;
  if (file.size > MAX_FILE_BYTES) return 'The file is over 100 MB.';
  return null;
}

/**
 * Sends a part its model or its drawing. The server keeps the file in place of the one the part had, reads a new drawing, and the
 * part's page analyses and costs it again by itself (its analysis starts on a new file): nothing is asked for here but the file.
 */
export function usePartFileUpload(itemId: string, kind: PartFileKind) {
  const queryClient = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const upload = async (file: File) => {
    const refused = partFileRefusal(kind, file);
    if (refused) { setProblem(refused); return; }
    setBusy(true);
    setProblem(null);
    try {
      const form = new FormData();
      form.append(PART_FILES[kind].field, file);
      await apiClient.uploadFiles(`/bom-items/${itemId}/files`, form);
      await queryClient.invalidateQueries({ queryKey: ['bom-items'] });
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'The file could not be uploaded.');
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  };
  return { input, busy, problem, choose: () => { input.current?.click(); }, chosen: (file: File | undefined) => { if (file) void upload(file); } };
}

/**
 * A button that sends the part its model or its drawing: "Upload" when it has none, "Replace" when it has one. What went wrong with
 * a chosen file is said beside it.
 */
export function PartFileButton({ itemId, kind, has, size = 'default', variant = 'default', label }: {
  itemId: string; kind: PartFileKind; has: boolean; size?: 'default' | 'sm'; variant?: 'default' | 'outline' | 'ghost'; label?: string;
}) {
  const { input, busy, problem, choose, chosen } = usePartFileUpload(itemId, kind);
  const file = PART_FILES[kind];
  const text = label ?? `${has ? 'Replace' : 'Upload'} ${file.name}`;
  return (
    <>
      {/* Hidden outright: the button is the control. A visually hidden input still put "No file chosen" into what a person copies or hears. */}
      <input
        ref={input} type="file" accept={file.types.join(',')} hidden data-testid={`part-file-input-${kind}`}
        onChange={event => { chosen(event.target.files?.[0]); }}
      />
      <Button type="button" size={size} variant={variant} disabled={busy} onClick={choose} className={size === 'sm' ? 'h-6 gap-1 px-2 text-[11px]' : undefined}>
        {busy ? <Loader2 className={size === 'sm' ? 'h-3 w-3 animate-spin' : 'h-4 w-4 animate-spin'} aria-hidden /> : <Upload className={size === 'sm' ? 'h-3 w-3' : 'h-4 w-4'} aria-hidden />}
        {busy ? 'Uploading' : text}
      </Button>
      {problem && <p role="alert" className={size === 'sm' ? 'text-[11px] text-destructive' : 'w-full text-sm text-destructive'}>{problem}</p>}
    </>
  );
}
