'use client';

import { useState } from 'react';

import { Input } from '@/components/ui/input';
import { BATCHES_PER_YEAR, batchSizeFor } from '@/lib/costing/batch-size';

/**
 * The batch size of a plan. It is never blank: with none set it shows the batch the cost will use (the yearly quantity over the runs
 * a year), and follows the yearly quantity. What the person types is theirs from then on; emptied and left, it goes back to that batch.
 */
export function BatchSizeField({ batchSize, annualVolume, onType }: {
  batchSize: number | null; annualVolume: number | null;
  /** What was typed, as text: the plan keeps it when it is a whole number, and none otherwise. */
  onType: (text: string) => void;
}) {
  // What is being typed, while the field is in hand: an emptied field can then be typed into.
  const [typing, setTyping] = useState<string | null>(null);
  return (
    <Input
      inputMode="numeric" data-testid="plan-batch-size" value={typing ?? (batchSize ?? batchSizeFor(annualVolume)).toString()}
      title={batchSize === null ? `The yearly quantity in ${BATCHES_PER_YEAR.toString()} batches. Type a number to set your own.` : undefined}
      onChange={event => { setTyping(event.target.value); onType(event.target.value); }}
      onBlur={() => { setTyping(null); }}
    />
  );
}
