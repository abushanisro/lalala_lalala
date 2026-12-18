'use client';

import { useState } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Check, Copy, Download, ExternalLink, FileText } from '@/components/ui/icons';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import type { AskReport } from '@/lib/api/drawing-readings';
import { reportFileName, reportToMarkdown } from '@/lib/intake/report-text';

export function ReportCard({ report }: { report: AskReport }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard.writeText(reportToMarkdown(report)).then(
      () => {
        setCopied(true);
        window.setTimeout(() => {
          setCopied(false);
        }, 2000);
      },
      () => {
        toast.error('Could not copy. Download it instead.');
      },
    );
  };
  const download = () => {
    const url = URL.createObjectURL(
      new Blob([reportToMarkdown(report)], { type: 'text/markdown;charset=utf-8' }),
    );
    const link = document.createElement('a');
    link.href = url;
    link.download = reportFileName(report);
    link.click();
    URL.revokeObjectURL(url);
  };
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setOpen(true);
        }}
        className="flex w-full max-w-md items-center gap-3 rounded-xl border bg-card px-4 py-3 text-left transition-colors hover:bg-accent/50"
      >
        <FileText className="h-5 w-5 shrink-0 text-primary" aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{report.title}</span>
          <span className="block text-xs text-muted-foreground">
            Report · {report.sections.length} section
            {report.sections.length === 1 ? '' : 's'}
          </span>
        </span>
        <ExternalLink className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
      </button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent
          side="right"
          className="flex w-full flex-col gap-0 p-0 sm:max-w-2xl"
        >
          <SheetHeader className="border-b px-6 py-4 text-left">
            <SheetTitle className="pr-8">{report.title}</SheetTitle>
            <SheetDescription className="sr-only">
              A report from EMITHRAN AI
            </SheetDescription>
            <div className="flex gap-2 pt-1">
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="gap-1.5"
                onClick={copy}
              >
                {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                {copied ? 'Copied' : 'Copy'}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="gap-1.5"
                onClick={download}
              >
                <Download className="h-4 w-4" /> Download
              </Button>
            </div>
          </SheetHeader>
          <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5">
            {report.sections.map((section, i) => {
              const columns = section.table?.columns ?? [];
              return (
                <section key={i} className="space-y-2">
                  {section.heading && (
                    <h3 className="text-sm font-semibold">{section.heading}</h3>
                  )}
                  {section.paragraphs.map((paragraph, j) => (
                    <p key={j} className="whitespace-pre-wrap text-sm text-foreground">
                      {paragraph}
                    </p>
                  ))}
                  {section.table && (
                    <div className="overflow-x-auto rounded-lg border">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            {section.table.columns.map((column, c) => (
                              <TableHead key={c} className="text-xs">
                                {column}
                              </TableHead>
                            ))}
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {section.table.rows.map((row, r) => (
                            <TableRow key={r}>
                              {columns.map((_, c) => (
                                <TableCell key={c} className="align-top text-xs">
                                  {row[c] ?? ''}
                                </TableCell>
                              ))}
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  )}
                </section>
              );
            })}
            {report.sources.length > 0 && (
              <section className="space-y-1.5 border-t pt-4">
                <h3 className="text-sm font-semibold">Sources</h3>
                <ul className="space-y-1 text-xs">
                  {report.sources.map((source) => (
                    <li key={source.url}>
                      <a
                        href={source.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-primary underline-offset-2 hover:underline"
                      >
                        {source.title}
                      </a>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}
