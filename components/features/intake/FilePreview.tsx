'use client';

import { useEffect, useState } from 'react';

import { LookViewer } from '@/components/features/workspace/LookViewer';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Box, Download, FileText, Image as ImageIcon, Loader2 } from '@/components/ui/icons';
import { cadPreviewsApi } from '@/lib/api/cad-previews';
import { fileFacts, intakeFileKind, isPicture } from '@/lib/intake/plan';

/** How a file is shown: a PDF in the browser's own viewer, a picture as it is, a STEP as its 3D model, a zip as what it holds. */
export type PreviewKind = 'pdf' | 'picture' | 'step' | 'pack';
export function previewKind(name: string): PreviewKind {
  if (/\.pdf$/i.test(name)) return 'pdf';
  if (isPicture(name)) return 'picture';
  if (/\.(step|stp)$/i.test(name)) return 'step';
  return 'pack';
}

/** The browser's own address for the file's bytes, made while the preview is open and given back when it closes. */
function useObjectUrl(file: File | null): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!file) { setUrl(null); return undefined; }
    const made = URL.createObjectURL(file);
    setUrl(made);
    return () => { URL.revokeObjectURL(made); };
  }, [file]);
  return url;
}

/** A STEP file's 3D model: meshed by the CAD engine on the first look (cad-previews; nothing is stored), then kept for this tab. */
function StepPreview({ file }: { file: File }) {
  const [mesh, setMesh] = useState<{ bytes: ArrayBuffer } | { error: string } | null>(null);
  useEffect(() => {
    let gone = false;
    setMesh(null);
    cadPreviewsApi.meshOf(file).then(bytes => { if (!gone) setMesh({ bytes }); },
      (error: unknown) => { if (!gone) setMesh({ error: error instanceof Error ? error.message : 'The 3D preview could not be made.' }); });
    return () => { gone = true; };
  }, [file]);
  if (mesh === null) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-5 w-5 animate-spin" /> Making its 3D model. A large model takes up to a minute.
      </div>
    );
  }
  if ('error' in mesh) return <p className="flex h-full items-center justify-center p-6 text-center text-sm text-muted-foreground" role="alert">{mesh.error}</p>;
  // The bytes are handed over as they are: the page's content policy lets no fetch read a blob: address.
  return <LookViewer url={`preview:${file.name}:${file.size}`} format="stl" bytes={mesh.bytes} />;
}

/**
 * A file added to the prompt, or sent with a message, opened to look at: a PDF in the browser's own viewer (its pages, zoom, print),
 * a picture at its size, a STEP file as its 3D model, a zip as what it is and what sending it does. Every one can be downloaded.
 */
export function FilePreview({ file, onClose }: { file: File | null; onClose: () => void }) {
  const url = useObjectUrl(file);
  const kind = file ? previewKind(file.name) : 'pack';
  const facts = file ? fileFacts(file.name, file.size) : '';
  const Icon = kind === 'picture' ? ImageIcon : kind === 'step' || (file && intakeFileKind(file.name) === 'cad') ? Box : FileText;
  return (
    <Dialog open={file !== null} onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="flex h-[90dvh] w-[min(72rem,calc(100vw-2rem))] max-w-none flex-col gap-0 overflow-hidden p-0 sm:max-w-none">
        <header className="flex shrink-0 items-center gap-3 border-b border-border px-5 py-3 pr-14">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"><Icon className="h-5 w-5" /></span>
          <div className="min-w-0 flex-1">
            <DialogTitle className="break-words text-base font-semibold">{file?.name}</DialogTitle>
            <DialogDescription className="text-xs">{facts}</DialogDescription>
          </div>
          {url && file && (
            <Button asChild variant="outline" size="sm" className="shrink-0 rounded-full">
              <a href={url} download={file.name}><Download className="mr-1.5 h-4 w-4" />Download</a>
            </Button>
          )}
        </header>
        <div className="min-h-0 flex-1 bg-muted/30">
          {file && url && kind === 'pdf' && <iframe src={url} title={file.name} className="h-full w-full border-0" />}
          {file && url && kind === 'picture' && (
            // eslint-disable-next-line @next/next/no-img-element -- a file held in the browser, not one Next can optimise
            <img src={url} alt={file.name} className="h-full w-full object-contain p-4" />
          )}
          {file && kind === 'step' && <StepPreview file={file} />}
          {file && kind === 'pack' && (
            <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center">
              <Box className="h-10 w-10 text-muted-foreground" />
              <p className="text-sm font-medium text-foreground">A pack of CAD files</p>
              <p className="max-w-md text-sm text-muted-foreground">
                Its STEP files are read when it is sent: each part&apos;s 3D model then shows in the chat, and its parts in the BOM beside it.
              </p>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
