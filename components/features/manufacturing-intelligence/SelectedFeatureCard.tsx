'use client';

import type { SelectedFeatureCard as Card } from '@/lib/features/selected-feature-card';
import { noPmiReason } from '@/lib/features/selection-pmi';

/** PMI lines shown on the card; the rest are in the Selected tab. */
const CARD_PMI_LINES = 5;

/** "24 s", "1.4 min". */
function fmtTime(sec: number): string {
  return sec < 60 ? `${Math.round(sec)} s` : `${(sec / 60).toLocaleString('en-US', { maximumFractionDigits: 1 })} min`;
}

/**
 * The CAD engine's extraction of the feature picked on the model, drawn over the viewer's top left corner, so a costing engineer can check
 * it against the part where they are looking. Read-only; the viewer lets it be dragged off the part. The full instance table and
 * the operations stay in the Geometric Cost Drivers panel's Selected tab.
 */
export function SelectedFeatureCard({ card, currencySymbol, action }: {
  card: Card;
  currencySymbol: string;
  /** Offered under the counts: selecting the rest of the feature's instances. */
  action?: { label: string; title: string; onClick: () => void };
}) {
  return (
    <div
      data-testid="selected-feature-card"
      className="w-64 overflow-hidden rounded-lg border border-white/15 bg-black/75 text-white shadow-lg backdrop-blur-sm"
    >
      <div className="px-3 pb-2 pt-2.5">
        <div className="flex items-center gap-2">
          <span className="truncate text-[13px] font-semibold">{card.title}</span>
          {card.variant && <span className="shrink-0 text-[11px] text-white/60">· {card.variant}</span>}
        </div>
        <div className="mt-0.5 text-[11px] text-white/60">
          {card.subtitle ?? `${card.count} ${card.count === 1 ? 'instance' : 'instances'} · ${card.faceCount} ${card.faceCount === 1 ? 'face' : 'faces'}`}
        </div>
        {action && (
          <button
            type="button"
            data-testid="selected-feature-select-all"
            title={action.title}
            className="mt-1.5 rounded border border-white/25 px-1.5 py-0.5 text-[11px] font-medium text-white/90 hover:bg-white/15"
            onPointerDown={(e) => { e.stopPropagation(); }}
            onClick={(e) => { e.stopPropagation(); action.onClick(); }}
          >
            {action.label}
          </button>
        )}
      </div>

      {card.facts.length > 0 && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 border-t border-white/10 px-3 py-2 text-[11px]">
          {card.facts.map((f) => (
            <div key={f.label} className="contents">
              <dt className="text-white/55">{f.label}</dt>
              <dd className="text-right font-medium tabular-nums [overflow-wrap:anywhere]">{f.value}</dd>
            </div>
          ))}
        </dl>
      )}

      {(card.operations.length > 0 || card.cost) && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 border-t border-white/10 px-3 py-2 text-[11px]">
          {card.operations.length > 0 && (
            <div className="contents">
              <dt className="text-white/55">Operation</dt>
              <dd className="truncate text-right font-medium">{card.operations.join(', ')}</dd>
            </div>
          )}
          {card.cost && (
            <div className="contents">
              <dt className="text-white/55">Cutting</dt>
              <dd className="text-right font-medium tabular-nums">
                {currencySymbol}{card.cost.cost.toFixed(2)} · {fmtTime(card.cost.timeSec)}
                {card.cost.allInstances > card.count && <span className="font-normal text-white/55"> (all {card.cost.allInstances})</span>}
              </dd>
            </div>
          )}
        </dl>
      )}

      {card.note && <div className="border-t border-white/10 px-3 py-2 text-[11px] leading-snug text-amber-200/90">{card.note}</div>}

      {card.pmi && (
        <div data-testid="selected-feature-pmi" className="border-t border-white/10 px-3 py-2 text-[11px]">
          <div className="mb-1 text-[10px] uppercase tracking-wider text-white/45">PMI on these faces{card.pmi.lines.length > 0 ? ` (${String(card.pmi.lines.length)})` : ''}</div>
          {card.pmi.lines.length === 0
            ? <div className="leading-snug text-white/65">{noPmiReason(card.pmi)}</div>
            : (
              <ul className="flex flex-col gap-1">
                {card.pmi.lines.slice(0, CARD_PMI_LINES).map((l) => (
                  <li key={l.id} className="flex items-baseline justify-between gap-2">
                    <span className="font-medium [overflow-wrap:anywhere]">{l.text}</span>
                    <span className={`shrink-0 text-[10px] ${l.needsReview ? 'text-amber-200/90' : 'text-white/55'}`}>{l.state}</span>
                  </li>
                ))}
                {card.pmi.lines.length > CARD_PMI_LINES && (
                  <li className="text-white/55">+{card.pmi.lines.length - CARD_PMI_LINES} more in the Selected tab</li>
                )}
              </ul>
            )}
        </div>
      )}

      <div className="border-t border-white/10 px-3 py-1.5 text-[10px] text-white/45">Measured from the CAD model · Ctrl, ⌘ or Shift + click adds a feature</div>
    </div>
  );
}

/** Shown beside a click on the model that has no extracted feature to show, saying why: so a click never silently does nothing. */
export function SelectionNotice({ title, detail }: { title: string; detail: string }) {
  return (
    <div
      data-testid="selection-notice"
      className="w-64 rounded-lg border border-white/15 bg-black/75 px-3 py-2.5 text-white shadow-lg backdrop-blur-sm"
    >
      <div className="text-[12px] font-semibold">{title}</div>
      <div className="mt-0.5 text-[11px] leading-snug text-white/65">{detail}</div>
    </div>
  );
}
