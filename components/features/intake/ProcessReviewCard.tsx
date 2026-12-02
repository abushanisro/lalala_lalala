'use client'

import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { CheckCircle2 } from '@/components/ui/icons'
import type { ProcessReview, ProcessSuggestion } from '@/lib/api/drawing-readings'
import { preselection } from '@/lib/intake/process-review'

/** What the OK of a review does, in the words of its button and of the line under it. */
const OK = {
  build: { button: 'OK, go on', after: 'The questions a cost still needs follow, and then each part is costed with its process.' },
  planner: { button: 'OK, go on', after: 'The plan is then made with these processes.' },
  ask: { button: 'OK, create and cost', after: 'The project, its BOM and the parts are then created, and each part is costed with its process.' },
} as const

/** What the OK does when no process of any part is costed here: it is still taken, so the chat never waits on a button that cannot be pressed. */
const NONE_COSTED = {
  build: 'None of these processes is costed in this installation: the parts are created without a cost.',
  planner: 'None of these processes is costed in this installation: the planner is told so.',
  ask: 'None of these processes is costed in this installation: the parts are created without a cost.',
} as const

/**
 * The processes each part of an upload could be made by, as one review in the chat: every part with what it is, its recommended
 * process first and the alternatives to switch to, each with why. A process this installation does not cost is shown and cannot be
 * chosen. One OK approves them all; once approved it is a short list of what was approved.
 */
export function ProcessReviewCard({ review, from, approved, passed = false, busy, onApprove }: {
  review: ProcessReview; from: 'build' | 'planner' | 'ask';
  /** What was approved, per part, once it was. */
  approved?: (string | null)[] | undefined;
  /** The plan went on without an OK (the person wrote to the planner instead): the review is shown, and can no longer be approved. */
  passed?: boolean;
  busy: boolean;
  /** Returns why it could not be taken, in words; null when it was. */
  onApprove: (chosen: (string | null)[]) => Promise<string | null>;
}) {
  const [chosen, setChosen] = useState<(string | null)[]>(() => preselection(review))
  const [why, setWhy] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  if (approved) {
    return (
      <div className="flex items-start gap-3 text-sm text-muted-foreground">
        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" />
        <div className="min-w-0">
          <p className="font-medium text-foreground">Processes approved</p>
          <ul className="mt-0.5 space-y-0.5">
            {review.suggestions.map((suggestion, i) => (
              <li key={i}><span className="text-foreground">{suggestion.part}</span>: {approved[i] ?? 'no process that is costed here'}</li>
            ))}
          </ul>
        </div>
      </div>
    )
  }
  const submit = async () => {
    setSending(true)
    setWhy(null)
    const refused = await onApprove(chosen)
    setSending(false)
    if (refused) setWhy(refused)
  }
  const none = chosen.every(process => process === null)
  const many = review.suggestions.length > 1
  return (
    <section aria-label="Processes to review" className="rounded-2xl border border-border bg-card shadow-sm">
      <div className="px-4 pt-4">
        <p className="font-medium text-foreground">{many ? `How these ${review.suggestions.length} parts could be made` : `How ${review.suggestions[0]?.part ?? 'the part'} could be made`}</p>
        <p className="mt-0.5 text-sm text-muted-foreground">The first process of {many ? 'each part' : 'the part'} is the recommended one. Switch where you disagree, then approve once.</p>
      </div>
      <div className="divide-y divide-border">
        {review.suggestions.map((suggestion, i) => (
          <PartProcesses key={i} index={i} suggestion={suggestion} many={many} chosen={chosen[i] ?? null} disabled={busy || sending || passed}
            onChoose={process => { setChosen(now => now.map((was, at) => (at === i ? process : was))) }} />
        ))}
      </div>
      {review.sources.length > 0 && (
        <p className="border-t border-border px-4 py-3 text-xs text-muted-foreground">
          From the web:{' '}
          {review.sources.map((source, i) => (
            <span key={source.url}>{i > 0 && ', '}<a href={source.url} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-foreground">{source.title}</a></span>
          ))}
        </p>
      )}
      {why && <p className="px-4 pb-2 text-sm text-destructive" role="alert">{why}</p>}
      <div className="flex items-center justify-between gap-3 border-t border-border px-4 py-3">
        <p className="text-xs text-muted-foreground">{passed ? 'The plan went on from what you wrote instead, so there is nothing to approve here.' : none ? NONE_COSTED[from] : OK[from].after}</p>
        {!passed && <Button type="button" size="sm" className="shrink-0" disabled={busy || sending} onClick={() => { void submit() }}>{OK[from].button}</Button>}
      </div>
    </section>
  )
}

/** One part of the review: what it is, and its processes as a choice of one. */
function PartProcesses({ index, suggestion, many, chosen, disabled, onChoose }: {
  index: number; suggestion: ProcessSuggestion; many: boolean; chosen: string | null; disabled: boolean; onChoose: (process: string) => void;
}) {
  const ROW = 'flex items-start gap-3 rounded-xl border px-3 py-2 text-sm transition-colors'
  const MARK = 'mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border text-xs font-medium tabular-nums'
  return (
    <fieldset className="p-2 pt-3" disabled={disabled}>
      <legend className="sr-only">{suggestion.part}</legend>
      <div className="px-2 pb-1">
        {many && <p className="text-sm font-medium text-foreground">{suggestion.part}{suggestion.refs.length > 1 && <span className="ml-2 text-xs font-normal text-muted-foreground">{suggestion.refs.length} parts</span>}</p>}
        <p className="text-sm text-muted-foreground">{suggestion.understood}</p>
      </div>
      <div className="space-y-1">
        {suggestion.options.map((option, i) => {
          const on = chosen === option.processGroup
          return (
            <label key={option.processGroup} className={`${ROW} relative ${option.available ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'} has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring ${on ? 'border-primary bg-primary/5' : option.available ? 'border-transparent hover:bg-muted/60' : 'border-transparent'}`}>
              <input type="radio" name={`process-${index}-${suggestion.part}`} className="sr-only" checked={on} disabled={!option.available} onChange={() => { onChoose(option.processGroup) }} />
              <span aria-hidden className={`${MARK} ${on ? 'border-primary bg-primary text-primary-foreground' : 'border-border text-muted-foreground'}`}>{i + 1}</span>
              <span className="min-w-0">
                <span className="font-medium text-foreground">{option.processGroup}</span>
                {i === 0 && <span className="ml-2 text-xs font-medium text-primary">Recommended</span>}
                {!option.available && <span className="ml-2 text-xs font-medium text-muted-foreground">Not available in this installation</span>}
                <span className="block text-muted-foreground">{option.why}</span>
              </span>
            </label>
          )
        })}
      </div>
    </fieldset>
  )
}
