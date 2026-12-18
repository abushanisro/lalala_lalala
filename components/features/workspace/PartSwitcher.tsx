'use client';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ChevronDown } from '@/components/ui/icons';
import type { WorkspacePart } from '@/lib/workspace/workspace';

export function PartSwitcher({
  parts,
  shown,
  onChoose,
}: {
  parts: readonly WorkspacePart[];
  shown: string;
  onChoose: (itemId: string) => void;
}) {
  const at = parts.findIndex((p) => p.itemId === shown);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={`Part ${at + 1} of ${parts.length}. Choose another part.`}
          className="h-8 gap-1 rounded-full px-3 text-sm font-medium text-foreground"
        >
          Part {at + 1} of {parts.length}{' '}
          <ChevronDown className="h-4 w-4 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        <DropdownMenuRadioGroup value={shown} onValueChange={onChoose}>
          {parts.map((part) => (
            <DropdownMenuRadioItem
              key={part.itemId}
              value={part.itemId}
              className="items-start"
            >
              <span className="min-w-0">
                <span className="block break-all font-medium">{part.file}</span>
                <span className="block text-xs text-muted-foreground">
                  {part.costed ? 'Costed' : 'Not costed yet'}
                </span>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
