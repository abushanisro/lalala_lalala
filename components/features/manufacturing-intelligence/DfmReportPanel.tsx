'use client';

import { ChevronRight, Loader2 } from 'lucide-react';
import { useState } from 'react';

import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import { useDfmReport, type DfmFinding, type DfmReport } from '@/lib/api/dfm-reports';

const SEVERITY = {
  critical: { label: 'Critical', dot: 'bg-destructive', text: 'text-destructive' },
  major: {
    label: 'Major',
    dot: 'bg-amber-500',
    text: 'text-amber-700 dark:text-amber-400',
  },
  minor: { label: 'Minor', dot: 'bg-muted-foreground/50', text: 'text-muted-foreground' },
} as const;

const PATH = { '2d': 'Drawing', '3d': '3D model' } as const;

export function DfmReportPanel({ itemId }: { itemId: string }) {
  const { data, isLoading, isError } = useDfmReport(itemId);
  if (isLoading) {
    return (
      <div className="flex items-center gap-2 px-3 py-3 text-xs text-muted-foreground">
        <Loader2 className="h-3.5 w-3.5 animate-spin" /> Checking the drawing and the 3D
        model…
      </div>
    );
  }
  if (isError || !data)
    return (
      <p className="px-3 py-3 text-xs text-muted-foreground">
        The DFM report could not be worked out now.
      </p>
    );
  return <DfmReportView report={data} />;
}

export function DfmReportView({ report }: { report: DfmReport }) {
  const notJudged = report.checks.filter(
    (c) => c.status === 'unavailable' || c.status === 'not_evaluated',
  );
  const { critical, major, minor, passed } = report.summary;
  return (
    <section className="border-b border-border px-3 py-3" aria-label="DFM report">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <h3 className="text-sm font-medium text-foreground">DFM report</h3>
        <span className="text-xs text-muted-foreground">
          {report.process ? `as ${report.process}` : 'no process set'} · from{' '}
          {[report.inputs.drawing && 'the drawing', report.inputs.model && 'the 3D model']
            .filter(Boolean)
            .join(' and ') || 'nothing yet'}
        </span>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        <span className={critical ? SEVERITY.critical.text : ''}>
          {critical} critical
        </span>{' '}
        · <span className={major ? SEVERITY.major.text : ''}>{major} major</span> ·{' '}
        {minor} minor · {passed} checks met · {notJudged.length} not judged
      </p>

      {report.findings.length > 0 && (
        <ul className="mt-2 space-y-1.5">
          {report.findings.map((f) => (
            <FindingRow key={f.id} finding={f} />
          ))}
        </ul>
      )}

      {report.missing.length > 0 && (
        <Fold title={`What the drawing leaves open (${report.missing.length})`}>
          <ul className="space-y-1">
            {report.missing.map((m, i) => (
              <li key={i} className="text-xs leading-snug">
                <span
                  className={
                    m.kind === 'conflict'
                      ? 'font-medium text-destructive'
                      : 'font-medium text-foreground'
                  }
                >
                  {m.kind === 'conflict'
                    ? 'Conflict: '
                    : m.kind === 'unsure'
                      ? 'Unsure: '
                      : ''}
                  {m.what}
                </span>
                <span className="text-muted-foreground"> {m.why}</span>
              </li>
            ))}
          </ul>
        </Fold>
      )}

      {notJudged.length > 0 && (
        <Fold title={`Not judged (${notJudged.length})`}>
          <ul className="space-y-1">
            {notJudged.map((c, i) => (
              <li key={i} className="text-xs leading-snug">
                <span className="font-medium text-foreground">{c.name}</span>
                <span className="text-muted-foreground">
                  {' '}
                  · {PATH[c.path]}
                  {c.status === 'unavailable' ? ' · needs the 3D model' : ''}: {c.detail}
                </span>
              </li>
            ))}
          </ul>
        </Fold>
      )}
    </section>
  );
}

function FindingRow({ finding: f }: { finding: DfmFinding }) {
  const s = SEVERITY[f.severity];
  return (
    <li className="rounded-md border border-border px-2.5 py-2">
      <div className="flex items-start gap-2">
        <span
          aria-hidden
          className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${s.dot}`}
        />
        <div className="min-w-0 flex-1">
          <p className="text-xs leading-snug text-foreground">
            <span className={`font-medium ${s.text}`}>{s.label}.</span> {f.title}
          </p>
          <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">
            {f.recommendation}
          </p>
          <p className="mt-1 text-[10px] text-muted-foreground">
            {PATH[f.path]} ·{' '}
            {f.confidence === 'verified'
              ? 'measured on the solid'
              : 'read from the drawing'}
            {f.limit ? ` · limit: ${f.limit}` : ''}
          </p>
          {f.evidence.length > 0 && (
            <p className="mt-0.5 text-[10px] text-muted-foreground" title={f.reference}>
              Evidence: {f.evidence.map((e) => e.says).join('; ')}
            </p>
          )}
        </div>
      </div>
    </li>
  );
}

function Fold({ title, children }: { title: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="mt-2">
      <CollapsibleTrigger className="flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground">
        <ChevronRight
          className={`h-3.5 w-3.5 transition-transform ${open ? 'rotate-90' : ''}`}
        />{' '}
        {title}
      </CollapsibleTrigger>
      <CollapsibleContent className="mt-1 pl-4">{children}</CollapsibleContent>
    </Collapsible>
  );
}
