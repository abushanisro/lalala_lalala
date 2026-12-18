import type { DrawingTolerance } from '@/lib/api/drawing-readings';
import { noteGroups } from '@/lib/intake/plain-note';
import { shapeSummary, type PlanPart } from '@/lib/intake/plan';

function Fact({ name, children }: { name: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{name}</dt>
      <dd className="min-w-0 break-words text-foreground">{children}</dd>
    </>
  );
}

const mm = (value: number): string =>
  `${(Math.round(value * 1000) / 1000).toString()} mm`;

const CONTROLS: Record<string, string> = {
  flatness: 'Flatness',
  straightness: 'Straightness',
  circularity: 'Circularity',
  cylindricity: 'Cylindricity',
  perpendicularity: 'Perpendicularity',
  parallelism: 'Parallelism',
  angularity: 'Angularity',
  position: 'Position',
  concentricity: 'Concentricity',
  symmetry: 'Symmetry',
  profile_of_a_line: 'Profile of a line',
  profile_of_a_surface: 'Profile of a surface',
  circular_runout: 'Runout',
  total_runout: 'Total runout',
};

export function toleranceRow(t: DrawingTolerance): {
  controls: string;
  on: string;
  within: string;
  count: number;
} {
  return {
    controls:
      t.kind === 'size' ? 'Size' : (CONTROLS[t.characteristic ?? ''] ?? 'Geometric'),
    on: t.nominalMm != null ? `${t.diameter ? 'Ø' : ''}${mm(t.nominalMm)}` : '',
    within: t.bandMm != null ? mm(t.bandMm) : (t.fit ?? ''),
    count: t.count,
  };
}

export function tightestFirst(
  tolerances: readonly DrawingTolerance[],
): DrawingTolerance[] {
  return [...tolerances].sort((a, b) => (a.bandMm ?? Infinity) - (b.bandMm ?? Infinity));
}

const FOLD = 'rounded-lg border border-border';
const FOLD_NAME =
  'cursor-pointer select-none px-3 py-2 text-sm font-medium text-foreground hover:bg-muted/60';

function Tolerances({ tolerances }: { tolerances: readonly DrawingTolerance[] }) {
  if (tolerances.length === 0) return null;
  const rows = tightestFirst(tolerances);
  const tightest = rows[0]?.bandMm;
  return (
    <details data-testid="plan-tolerances" className={FOLD}>
      <summary className={FOLD_NAME}>
        Tolerances{' '}
        <span className="font-normal tabular-nums text-muted-foreground">
          {tolerances.length}
          {tightest != null ? ` · tightest ${mm(tightest)}` : ''}
        </span>
      </summary>
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr className="text-left text-xs text-muted-foreground">
            <th scope="col" className="px-3 pb-1 font-medium">
              Controls
            </th>
            <th scope="col" className="px-3 pb-1 font-medium">
              On
            </th>
            <th scope="col" className="px-3 pb-1 text-right font-medium">
              Within
            </th>
            <th scope="col" className="px-3 pb-1 text-right font-medium">
              Features
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((t, i) => {
            const row = toleranceRow(t);
            return (
              <tr
                key={`${i.toString()}:${t.stated}`}
                title={t.stated}
                className="border-t border-border/60"
              >
                <td className="px-3 py-1 text-foreground">
                  {row.controls}
                  {t.unsure && (
                    <span className="ml-2 text-xs font-medium text-amber-700 dark:text-amber-400">
                      check
                    </span>
                  )}
                </td>
                <td className="px-3 py-1 tabular-nums text-muted-foreground">{row.on}</td>
                <td className="px-3 py-1 text-right font-medium tabular-nums text-foreground">
                  {row.within}
                </td>
                <td className="px-3 py-1 text-right tabular-nums text-muted-foreground">
                  {row.count}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </details>
  );
}

function Notes({ name, notes }: { name: string; notes: readonly string[] }) {
  if (notes.length === 0) return null;
  return (
    <div className="px-3 pb-3">
      <p className="pb-1 text-xs font-medium text-muted-foreground">
        {name} <span className="font-normal tabular-nums">{notes.length}</span>
      </p>
      <ul className="list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-foreground marker:text-muted-foreground">
        {notes.map((note, i) => (
          <li key={`${i.toString()}:${note}`} className="break-words">
            {note}
          </li>
        ))}
      </ul>
    </div>
  );
}

function ToCheck({ points }: { points: readonly string[] }) {
  if (points.length === 0) return null;
  const { missing, assumed } = noteGroups(points);
  return (
    <details data-testid="plan-to-check" className={FOLD}>
      <summary className={FOLD_NAME}>
        To check on the drawing{' '}
        <span className="font-normal tabular-nums text-muted-foreground">
          {points.length}
        </span>
      </summary>
      <Notes name="Not given on the drawing" notes={missing} />
      <Notes name="How it was read" notes={assumed} />
    </details>
  );
}

export function PlanPartFacts({ part }: { part: PlanPart }) {
  return (
    <div className="space-y-2">
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
        <Fact name="Drawing">{part.file}</Fact>
        <Fact name="3D model">{part.model ?? 'None'}</Fact>
        {part.shape && <Fact name="Size">{shapeSummary(part.shape, part.holes)}</Fact>}
        <Fact name="Material on the drawing">{part.materialRead ?? 'Not stated'}</Fact>
        <Fact name="Quantity">
          <span className="tabular-nums">{part.quantity}</span>
        </Fact>
        {part.generalTolerance && (
          <Fact name="General tolerance">{part.generalTolerance}</Fact>
        )}
        {part.processReason && <Fact name="Why this process">{part.processReason}</Fact>}
      </dl>
      <Tolerances tolerances={part.tolerances ?? []} />
      <ToCheck points={part.unsure} />
    </div>
  );
}
