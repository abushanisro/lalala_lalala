'use client';

import { useState } from 'react';

import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { ChevronsUpDown, Search } from '@/components/ui/icons';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';

const ROW =
  'flex min-h-10 items-center gap-3 rounded-xl border px-3 py-2 text-sm transition-colors';
const MARK =
  'flex h-5 w-5 shrink-0 items-center justify-center rounded-md border text-xs font-medium tabular-nums';

export function ListSearch({
  rest,
  listed,
  label,
  onChoose,
}: {
  rest: readonly string[];
  listed: string;
  label?: string;
  onChoose: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          role="combobox"
          aria-expanded={open}
          aria-label={label ?? `Search ${listed}`}
          data-testid="question-list"
          className={`${ROW} w-full border-border text-left text-muted-foreground hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring`}
        >
          <span aria-hidden className={`${MARK} border-border text-muted-foreground`}>
            <Search className="h-3 w-3" />
          </span>
          <span className="min-w-0 flex-1 truncate">Search {listed}</span>
          <ChevronsUpDown aria-hidden className="h-4 w-4 shrink-0 opacity-60" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        collisionPadding={12}
        className="w-(--radix-popover-trigger-width) p-0"
      >
        <Command>
          <CommandInput placeholder={`Search ${listed}`} />
          <CommandList className="max-h-[min(300px,calc(var(--radix-popover-content-available-height)-44px))]">
            <CommandEmpty>None matches.</CommandEmpty>
            <CommandGroup>
              {rest.map((value) => (
                <CommandItem
                  key={value}
                  value={value}
                  className="font-normal text-foreground"
                  onSelect={() => {
                    onChoose(value);
                    setOpen(false);
                  }}
                >
                  <span className="truncate">{value}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
