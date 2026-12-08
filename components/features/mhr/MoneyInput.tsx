'use client';

import { useState } from 'react';

import { Input } from '@/components/ui/input';
import { shownAmount, usdFromAmount } from '@/lib/mhr/hr-rates-display';

interface MoneyInputProps {
  id: string;
  /** The stored amount, in US dollars. */
  usd: number | null | undefined;
  /** Units of the shown currency in one US dollar (1 = the field is in dollars). */
  perUsd: number;
  /** Decimal places shown in a currency other than the dollar. */
  decimals: number;
  onUsdChange: (usd: number | undefined) => void;
  placeholder?: string;
}

/**
 * A money field that is stored in US dollars and shown, and typed, in the currency the page shows. The stored figure changes only
 * when the person types: a field that is not touched keeps its exact dollars, so opening and saving a record moves nothing.
 */
export function MoneyInput({ id, usd, perUsd, decimals, onUsdChange, placeholder }: MoneyInputProps) {
  // What is being typed; null when the field is not being edited (it then shows the stored amount).
  const [typing, setTyping] = useState<string | null>(null);
  return (
    <Input
      id={id}
      type="number"
      step="any"
      min="0"
      inputMode="decimal"
      value={typing ?? shownAmount(usd, perUsd, decimals)}
      onChange={(e) => { setTyping(e.target.value); onUsdChange(usdFromAmount(e.target.value, perUsd)); }}
      onBlur={() => { setTyping(null); }}
      placeholder={placeholder}
    />
  );
}
