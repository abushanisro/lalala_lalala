import { shapeSummary, toleranceAsWritten, type PlanPart } from '@/lib/intake/plan';

/** One fact of a part: its name in a column of its own, so every value starts at the same place. */
function Fact({ name, children }: { name: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{name}</dt>
      <dd className="min-w-0 break-words text-foreground">{children}</dd>
    </>
  );
}

/** A list of points kept folded under its count: a long reading is one line until it is asked for. */
function Points({ name, points, testId }: { name: string; points: readonly string[]; testId: string }) {
  if (points.length === 0) return null;
  return (
    <details data-testid={testId} className="rounded-lg border border-border">
      <summary className="cursor-pointer select-none px-3 py-2 text-sm font-medium text-foreground hover:bg-muted/60">
        {name} <span className="font-normal tabular-nums text-muted-foreground">{points.length}</span>
      </summary>
      <ul className="list-disc space-y-1 px-3 pb-3 pl-8 text-sm text-foreground marker:text-muted-foreground">
        {points.map((point, i) => <li key={`${i.toString()}:${point}`} className="break-words">{point}</li>)}
      </ul>
    </details>
  );
}

/**
 * What was read of one part of the plan, under its four fields: the short facts as an aligned list, then what the drawing states
 * at length (its tolerances, and the points a person should check) as folded lists of points. Nothing of the reading is left out.
 */
export function PlanPartFacts({ part }: { part: PlanPart }) {
  const all = part.tolerances ?? [];
  const tolerances = all.filter(t => !t.unsure).map(toleranceAsWritten);
  const toCheck = [...all.filter(t => t.unsure).map(toleranceAsWritten), ...part.unsure];
  return (
    <div className="space-y-2">
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
        <Fact name="Drawing">{part.file}</Fact>
        <Fact name="3D model">{part.model ?? 'None'}</Fact>
        {part.shape && <Fact name="Size">{shapeSummary(part.shape, part.holes)}</Fact>}
        <Fact name="Material on the drawing">{part.materialRead ?? 'Not stated'}</Fact>
        <Fact name="Quantity"><span className="tabular-nums">{part.quantity}</span></Fact>
        {part.generalTolerance && <Fact name="General tolerance">{part.generalTolerance}</Fact>}
        {part.processReason && <Fact name="Why this process">{part.processReason}</Fact>}
      </dl>
      <Points name="Tolerances" points={tolerances} testId="plan-tolerances" />
      <Points name="To check on the drawing" points={toCheck} testId="plan-to-check" />
    </div>
  );
}
