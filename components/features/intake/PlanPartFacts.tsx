import type { DrawingTolerance } from '@/lib/api/drawing-readings';
import { noteGroups } from '@/lib/intake/plain-note';
import { shapeSummary, type PlanPart } from '@/lib/intake/plan';

/** One fact of a part: its name in a column of its own, so every value starts at the same place. */
function Fact({ name, children }: { name: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{name}</dt>
      <dd className="min-w-0 break-words text-foreground">{children}</dd>
    </>
  );
}

/** A length in millimetres as it is read: three decimals at most, so a 0.0254 mm zone is not shown as 0.03. */
const mm = (value: number): string => `${(Math.round(value * 1000) / 1000).toString()} mm`;

/** What a tolerance controls, in words: the drawing's symbol is not needed to read it. */
const CONTROLS: Record<string, string> = {
  flatness: 'Flatness', straightness: 'Straightness', circularity: 'Circularity', cylindricity: 'Cylindricity', perpendicularity: 'Perpendicularity',
  parallelism: 'Parallelism', angularity: 'Angularity', position: 'Position', concentricity: 'Concentricity', symmetry: 'Symmetry',
  profile_of_a_line: 'Profile of a line', profile_of_a_surface: 'Profile of a surface', circular_runout: 'Runout', total_runout: 'Total runout',
};

/** One tolerance as a row reads it: what it controls, the size it is on, the band it allows and how many features carry it. */
export function toleranceRow(t: DrawingTolerance): { controls: string; on: string; within: string; count: number } {
  return {
    controls: t.kind === 'size' ? 'Size' : CONTROLS[t.characteristic ?? ''] ?? 'Geometric',
    on: t.nominalMm != null ? `${t.diameter ? 'Ø' : ''}${mm(t.nominalMm)}` : '',
    within: t.bandMm != null ? mm(t.bandMm) : t.fit ?? '',
    count: t.count,
  };
}

/** The tolerances with the tightest first: the ones a process has to be chosen for are read before the loose ones. */
export function tightestFirst(tolerances: readonly DrawingTolerance[]): DrawingTolerance[] {
  return [...tolerances].sort((a, b) => (a.bandMm ?? Infinity) - (b.bandMm ?? Infinity));
}

const FOLD = 'rounded-lg border border-border';
const FOLD_NAME = 'cursor-pointer select-none px-3 py-2 text-sm font-medium text-foreground hover:bg-muted/60';

/**
 * The tolerances of a part as a table in words and millimetres, the tightest first, folded under their count and the tightest band.
 * A row the reader could not read clearly says so. The callout as the drawing writes it is the row's title.
 */
function Tolerances({ tolerances }: { tolerances: readonly DrawingTolerance[] }) {
  if (tolerances.length === 0) return null;
  const rows = tightestFirst(tolerances);
  const tightest = rows[0]?.bandMm;
  return (
    <details data-testid="plan-tolerances" className={FOLD}>
      <summary className={FOLD_NAME}>
        Tolerances <span className="font-normal tabular-nums text-muted-foreground">{tolerances.length}{tightest != null ? ` · tightest ${mm(tightest)}` : ''}</span>
      </summary>
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr className="text-left text-xs text-muted-foreground">
            <th scope="col" className="px-3 pb-1 font-medium">Controls</th>
            <th scope="col" className="px-3 pb-1 font-medium">On</th>
            <th scope="col" className="px-3 pb-1 text-right font-medium">Within</th>
            <th scope="col" className="px-3 pb-1 text-right font-medium">Features</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((t, i) => {
            const row = toleranceRow(t);
            return (
              <tr key={`${i.toString()}:${t.stated}`} title={t.stated} className="border-t border-border/60">
                <td className="px-3 py-1 text-foreground">
                  {row.controls}
                  {t.unsure && <span className="ml-2 text-xs font-medium text-amber-700 dark:text-amber-400">check</span>}
                </td>
                <td className="px-3 py-1 tabular-nums text-muted-foreground">{row.on}</td>
                <td className="px-3 py-1 text-right font-medium tabular-nums text-foreground">{row.within}</td>
                <td className="px-3 py-1 text-right tabular-nums text-muted-foreground">{row.count}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </details>
  );
}

/** One list of the reader's notes, each in full and in plain words. */
function Notes({ name, notes }: { name: string; notes: readonly string[] }) {
  if (notes.length === 0) return null;
  return (
    <div className="px-3 pb-3">
      <p className="pb-1 text-xs font-medium text-muted-foreground">{name} <span className="font-normal tabular-nums">{notes.length}</span></p>
      <ul className="list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-foreground marker:text-muted-foreground">
        {notes.map((note, i) => <li key={`${i.toString()}:${note}`} className="break-words">{note}</li>)}
      </ul>
    </div>
  );
}

/**
 * The reader's notes to check, folded under their count: first what the drawing does not give, then how the reader took what it
 * does give. Every note is there in full, in plain words (lib/intake/plain-note.ts).
 */
function ToCheck({ points }: { points: readonly string[] }) {
  if (points.length === 0) return null;
  const { missing, assumed } = noteGroups(points);
  return (
    <details data-testid="plan-to-check" className={FOLD}>
      <summary className={FOLD_NAME}>To check on the drawing <span className="font-normal tabular-nums text-muted-foreground">{points.length}</span></summary>
      <Notes name="Not given on the drawing" notes={missing} />
      <Notes name="How it was read" notes={assumed} />
    </details>
  );
}

/**
 * What was read of one part of the plan, under its four fields: the short facts as an aligned list, then its tolerances as a table
 * and the points a person should check as two lists, both folded. Nothing of the reading is left out.
 */
export function PlanPartFacts({ part }: { part: PlanPart }) {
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
      <Tolerances tolerances={part.tolerances ?? []} />
      <ToCheck points={part.unsure} />
    </div>
  );
}
