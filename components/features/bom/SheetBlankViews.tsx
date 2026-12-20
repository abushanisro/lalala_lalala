'use client';

import { LayoutGrid, Scan } from 'lucide-react';
import { useState, type ComponentProps } from 'react';

import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FlatPatternView } from '@/components/ui/flat-pattern-view';
import { NestView } from '@/components/ui/nest-view';

type FlatProps = ComponentProps<typeof FlatPatternView>;
type NestProps = ComponentProps<typeof NestView>;

interface SheetBlankViewsProps {
  flat: FlatProps;
  nest: NestProps;
}

const BUTTON =
  'inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium rounded transition-colors text-muted-foreground hover:text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

export function SheetBlankViews({ flat, nest }: SheetBlankViewsProps) {
  const [open, setOpen] = useState<'flat' | 'nest' | null>(null);
  const material = [nest.materialLabel, nest.gradeLabel].filter(Boolean).join(' ');
  return (
    <>
      <div className="flex items-center gap-0.5 shrink-0">
        <button
          type="button"
          onClick={() => {
            setOpen('flat');
          }}
          className={BUTTON}
          title="Flat pattern: the unfolded blank this part is cut from"
        >
          <Scan className="h-3 w-3" aria-hidden />
          Flat pattern
        </button>
        <button
          type="button"
          onClick={() => {
            setOpen('nest');
          }}
          className={BUTTON}
          title="Nest: the blank laid out on the sheet it is cut from"
        >
          <LayoutGrid className="h-3 w-3" aria-hidden />
          Nest
        </button>
      </div>
      <Dialog
        open={open === 'flat'}
        onOpenChange={(o) => {
          setOpen(o ? 'flat' : null);
        }}
      >
        <DialogContent className="max-w-[95vw] w-[1100px] h-[85vh] flex flex-col p-0 gap-0 bg-[#2b2b2b] border-[#555555] text-white">
          <DialogHeader className="px-4 py-3 border-b border-[#555555] shrink-0">
            <DialogTitle className="text-white text-sm font-medium">
              Flat Pattern{flat.partName ? ` — ${flat.partName}` : ''}
            </DialogTitle>
          </DialogHeader>
          <FlatPatternView {...flat} />
        </DialogContent>
      </Dialog>
      <Dialog
        open={open === 'nest'}
        onOpenChange={(o) => {
          setOpen(o ? 'nest' : null);
        }}
      >
        <DialogContent className="max-w-[95vw] w-[1400px] h-[90vh] flex flex-col p-0 gap-0 bg-[#2b2b2b] border-[#555555] text-white">
          <DialogHeader className="px-4 py-3 border-b border-[#555555] shrink-0">
            <DialogTitle className="text-white text-sm font-medium">
              Nest — true (real-shape) 2D nesting{material ? ` · ${material}` : ''}
            </DialogTitle>
          </DialogHeader>
          <NestView {...nest} />
        </DialogContent>
      </Dialog>
    </>
  );
}
