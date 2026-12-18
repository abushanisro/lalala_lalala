'use client';

import { useState } from 'react';

import { Input } from '@/components/ui/input';
import { BATCHES_PER_YEAR, batchSizeFor } from '@/lib/costing/batch-size';

export function BatchSizeField({
  batchSize,
  annualVolume,
  onType,
}: {
  batchSize: number | null;
  annualVolume: number | null;
  onType: (text: string) => void;
}) {
  const [typing, setTyping] = useState<string | null>(null);
  return (
    <Input
      inputMode="numeric"
      data-testid="plan-batch-size"
      value={typing ?? (batchSize ?? batchSizeFor(annualVolume)).toString()}
      title={
        batchSize === null
          ? `The yearly quantity in ${BATCHES_PER_YEAR.toString()} batches. Type a number to set your own.`
          : undefined
      }
      onChange={(event) => {
        setTyping(event.target.value);
        onType(event.target.value);
      }}
      onBlur={() => {
        setTyping(null);
      }}
    />
  );
}
