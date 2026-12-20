'use client';

import { useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { FlatPatternView } from '@/components/ui/flat-pattern-view';
import { Download, FileDown, Loader2, Upload } from '@/components/ui/icons';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NestView } from '@/components/ui/nest-view';
import { Progress } from '@/components/ui/progress';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { spendingOn } from '@/lib/ai/subject';
import { drawingPacksApi, type PackAiStep } from '@/lib/api/drawing-packs';
import { drawingReadingsApi } from '@/lib/api/drawing-readings';
import { useBOMItem } from '@/lib/api/hooks/useBOMItems';
import { useFactories } from '@/lib/api/hooks/useFx';
import {
  rawMaterialsListQuery,
  statedMaterialMatch,
} from '@/lib/api/hooks/useRawMaterials';
import {
  materialPickerQuery,
  PROCESS_MATERIALS,
} from '@/lib/features/material-picker-query';
import { intakeApi } from '@/lib/intake/api';
import {
  aiSpendTotals,
  PACK_COLUMNS,
  packZip,
  quoteRatesSaid,
  stepName,
  tokensOf,
} from '@/lib/intake/pack-report';
import { beginIntake, runIntake, type Made } from '@/lib/intake/run';
import {
  drawingsOf,
  runSheetPack,
  type GradeChoice,
  type PackDeps,
  type PackPart,
  type PackSettings,
} from '@/lib/intake/sheet-pack';

const KEPT = 'sheetMetalPack.last';
const SHOWN = [
  'partNumber',
  'grade',
  'thickness',
  'blank',
  'pps',
  'utilisation',
  'cutter',
  'cutLength',
  'pierces',
  'bends',
  'cycle',
  'gross',
  'materialCost',
  'process',
  'partCost',
  'exWorks',
];

interface KeptPack {
  made: Made;
  settings: PackSettings;
  parts: PackPart[];
}

const STATE_LABEL: Record<PackPart['state'], string> = {
  waiting: 'Waiting',
  reading: 'Reading',
  costing: 'Costing',
  costed: 'Costed',
  not_costed: 'Not costed',
  failed: 'Failed',
};

const STATE_VARIANT: Record<
  PackPart['state'],
  'default' | 'secondary' | 'destructive' | 'outline'
> = {
  waiting: 'outline',
  reading: 'secondary',
  costing: 'secondary',
  costed: 'default',
  not_costed: 'outline',
  failed: 'outline',
};

const today = () => new Date().toISOString().slice(0, 10);
const usd = (v: number) => `$${v.toFixed(2)}`;

function keptPack(): KeptPack | null {
  try {
    const raw = window.localStorage.getItem(KEPT);
    return raw ? (JSON.parse(raw) as KeptPack) : null;
  } catch {
    return null;
  }
}

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function PartDetail({
  part,
  settings,
  projectId,
  onClose,
}: {
  part: PackPart;
  settings: PackSettings;
  projectId: string | null;
  onClose: () => void;
}) {
  const row = part.row;
  const { data: item } = useBOMItem(part.itemId ?? undefined);
  const summary = (
    item?.featureGraph as { summary?: Record<string, unknown> } | undefined
  )?.summary;
  const outline = summary?.flatPatternOutlinePointsMm as number[][] | undefined;
  const holes = summary?.flatPatternHolesMm as
    { cx_mm: number; cy_mm: number; diameter_mm: number }[] | undefined;
  const money = (v: number | null) =>
    v == null ? '—' : `${row?.currencySymbol ?? ''}${v.toFixed(2)}`;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-h-[90vh] max-w-5xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{(row?.partNumber ?? '') || part.file}</DialogTitle>
          <DialogDescription>{row?.name ?? part.detail}</DialogDescription>
        </DialogHeader>
        {row && (
          <div className="space-y-4">
            <div className="grid gap-2 text-sm sm:grid-cols-3">
              <p>
                Material: <span className="font-medium">{row.materialGrade ?? '—'}</span>
              </p>
              <p>
                Blank:{' '}
                <span className="font-medium">
                  {row.blankLengthMm != null
                    ? `${row.blankLengthMm.toFixed(1)} × ${(row.blankWidthMm ?? 0).toFixed(1)} mm`
                    : '—'}
                </span>
              </p>
              <p>
                Part cost: <span className="font-medium">{money(row.partCost)}</span>
              </p>
              <p>
                Ex-works price:{' '}
                <span className="font-medium">{money(row.quote?.total ?? null)}</span>
              </p>
            </div>
            {part.gradeWhy && (
              <p className="text-sm text-muted-foreground">Grade: {part.gradeWhy}</p>
            )}
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Operation</TableHead>
                  <TableHead>Machine</TableHead>
                  <TableHead className="text-right">Cycle (s)</TableHead>
                  <TableHead className="text-right">Machine</TableHead>
                  <TableHead className="text-right">Labour</TableHead>
                  <TableHead className="text-right">Setup</TableHead>
                  <TableHead className="text-right">Inspection & yield</TableHead>
                  <TableHead className="text-right">Total</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {row.operations.map((o, i) => (
                  <TableRow key={`${o.process}-${i}`}>
                    <TableCell>{o.process}</TableCell>
                    <TableCell className="max-w-[16rem] truncate" title={o.machine}>
                      {o.machine}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {o.cycleSec.toFixed(1)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {money(o.machineCost)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {money(o.labourCost)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {money(o.setupCost)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {money(o.otherCost)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {money(o.totalCost)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {row.notes.length > 0 && (
              <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
                {row.notes.map((note) => (
                  <li key={note}>{note}</li>
                ))}
              </ul>
            )}
            <div className="grid gap-4 lg:grid-cols-2">
              <div className="flex h-80 flex-col overflow-hidden rounded-lg bg-slate-900">
                <FlatPatternView
                  bomItemId={row.itemId}
                  partName={row.name}
                  outlinePointsMm={outline}
                  holesMm={holes}
                  outlineSource={row.blankSource ?? 'unavailable'}
                  boundingLengthMm={row.blankLengthMm ?? undefined}
                  boundingWidthMm={row.blankWidthMm ?? undefined}
                  gradeLabel={row.materialGrade ?? undefined}
                  thicknessMm={row.thicknessMm ?? undefined}
                  cutLengthMm={row.cutLengthMm ?? undefined}
                  bendCount={row.bends ?? undefined}
                  pierceCount={row.pierces ?? undefined}
                />
              </div>
              <div className="flex h-80 flex-col overflow-hidden rounded-lg bg-slate-900">
                <NestView
                  bomItemId={row.itemId}
                  quantity={settings.batchSize}
                  sheetWidthMm={row.sheetWidthMm ?? undefined}
                  sheetLengthMm={row.sheetLengthMm ?? undefined}
                  kerfMm={row.kerfMm ?? undefined}
                  edgeMarginMm={row.edgeMarginMm ?? undefined}
                  gradeLabel={row.materialGrade ?? undefined}
                  thicknessMm={row.thicknessMm ?? undefined}
                />
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              {row.hasDxf && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    void drawingPacksApi.dxf(row.itemId).then((blob) => {
                      save(blob, `${row.partNumber || 'part'}-flat-pattern.dxf`);
                    })
                  }
                >
                  <FileDown className="mr-2 h-4 w-4" aria-hidden />
                  Flat pattern DXF
                </Button>
              )}
              {item?.bomId && projectId && (
                <Button variant="outline" size="sm" asChild>
                  <Link
                    href={`/projects/${projectId}/bom/${item.bomId}/items/${row.itemId}/manufacturing-intelligence`}
                  >
                    Open the part
                  </Link>
                </Button>
              )}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function SheetMetalPack() {
  const queryClient = useQueryClient();
  const { data: factories } = useFactories();
  const locations = useMemo(() => (factories ?? []).map((f) => f.location), [factories]);
  const [settings, setSettings] = useState<PackSettings>({
    name: `Sheet metal pack ${today()}`,
    location: 'India',
    batchSize: 100,
    annualVolume: 1200,
    test: false,
  });
  const [drawings, setDrawings] = useState<File[]>([]);
  const [parts, setParts] = useState<PackPart[]>([]);
  const [made, setMade] = useState<Made | null>(null);
  const [running, setRunning] = useState(false);
  const [steps, setSteps] = useState<PackAiStep[]>([]);
  const [zipping, setZipping] = useState<{ done: number; of: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<PackPart | null>(null);
  const stop = useRef(false);
  const bom = useRef<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const show = (part: PackPart) => {
    opener.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setOpen(part);
  };

  useEffect(() => {
    const kept = keptPack();
    if (!kept) return;
    setMade(kept.made);
    setSettings(kept.settings);
    setParts(kept.parts);
    bom.current = kept.made.bomId;
  }, []);

  useEffect(() => {
    if (made)
      window.localStorage.setItem(
        KEPT,
        JSON.stringify({ made, settings, parts } satisfies KeptPack),
      );
  }, [made, settings, parts]);

  const refreshSpend = useCallback(async () => {
    if (!made) return;
    setSteps(await drawingPacksApi.aiSpend(made.bomId).catch(() => []));
  }, [made]);

  useEffect(() => {
    if (made && !running) void refreshSpend();
  }, [made, running, refreshSpend]);

  const grade = useCallback(
    async (
      stated: string,
      processGroup: string,
      partName: string,
    ): Promise<GradeChoice> => {
      const match = await statedMaterialMatch(stated, processGroup).catch(() => null);
      if (match?.found === 'in_process' && match.material)
        return { grade: match.material, why: match.reason };
      const list = await queryClient.query(
        rawMaterialsListQuery(
          materialPickerQuery({ processGroup, group: PROCESS_MATERIALS }),
        ),
      );
      const choices = [...new Set(list.items.map((m) => m.material))].sort((a, b) =>
        a.localeCompare(b),
      );
      const picked = await drawingReadingsApi
        .pick({
          purpose: 'material',
          choices,
          part: {
            name: partName,
            processGroup,
            materialRead: stated,
            seen: '',
            note: '',
          },
        })
        .catch(() => null);
      const first = picked?.picks[0];
      return first
        ? {
            grade: first.choice,
            why: `${first.why} The drawing's "${stated}" is not itself in the material database: this is the closest grade there.`,
          }
        : {
            grade: null,
            why: match?.reason ?? `"${stated}" is not in the material database.`,
          };
    },
    [queryClient],
  );

  const choose = async (files: FileList | null) => {
    setError(null);
    if (!files) return;
    const found = await drawingsOf([...files]).catch(() => []);
    if (found.length === 0) setError('No PDF drawing was found in what you chose.');
    setDrawings(found);
  };

  const start = async () => {
    if (drawings.length === 0) return;
    setError(null);
    setRunning(true);
    stop.current = false;
    setParts([]);
    setSteps([]);
    const deps: PackDeps = {
      read: async (file) => (await drawingReadingsApi.read(file)).reading,
      grade,
      begin: (plan, onEvent) => beginIntake(plan, intakeApi, onEvent),
      run: (plan, files, onEvent, at) =>
        runIntake(plan, files, intakeApi, onEvent, undefined, () => stop.current, at),
      row: (itemId, location) => drawingPacksApi.row(itemId, location),
    };
    const seen = new Map<string, PackPart>();
    try {
      await spendingOn(
        () => ({ bomId: bom.current, runKind: settings.test ? 'test' : 'production' }),
        () =>
          runSheetPack(
            drawings,
            settings,
            deps,
            (part) => {
              seen.set(part.key, part);
              setParts([...seen.values()]);
            },
            (m) => {
              bom.current = m.bomId;
              setMade(m);
            },
            () => stop.current,
          ),
      );
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : 'The pack could not be started.',
      );
    } finally {
      setRunning(false);
    }
  };

  const refreshRows = async () => {
    const next = await Promise.all(
      parts.map(async (p) =>
        p.itemId
          ? {
              ...p,
              row: await drawingPacksApi
                .row(p.itemId, settings.location)
                .catch(() => p.row),
            }
          : p,
      ),
    );
    setParts(next);
    await refreshSpend();
  };

  const download = async () => {
    const rows = parts.flatMap((p) => (p.row ? [{ part: p, row: p.row }] : []));
    if (rows.length === 0) return;
    setZipping({ done: 0, of: rows.length });
    const byName = new Map(drawings.map((d) => [d.name, d]));
    const totals = aiSpendTotals(steps);
    const about = [
      `Sheet metal pack: ${settings.name}`,
      `Costed in ${settings.location}, batch ${settings.batchSize}, ${settings.annualVolume} a year.`,
      `Parts: ${parts.length}; costed: ${parts.filter((p) => p.state === 'costed').length}.`,
      'Columns follow the reference should-cost report for sheet metal (nesting, cutting, blank, material, process, part cost), then the ex-works price.',
      ...quoteRatesSaid(rows.map((r) => r.row)),
      ...totals.map(
        (t) =>
          `AI ${t.runKind}: ${t.calls} calls, ${t.tokens.toLocaleString('en-US')} tokens, ${usd(t.costUsd)}.`,
      ),
    ];
    try {
      const blob = await packZip(
        rows.map(({ part, row }) => ({
          part: row,
          drawing: byName.get(part.file) ?? null,
        })),
        steps,
        about,
        {
          costReport: (id) => drawingPacksApi.costReport(id, settings.location),
          dxf: (id) => drawingPacksApi.dxf(id),
        },
        (done, of) => {
          setZipping({ done, of });
        },
      );
      save(blob, `${settings.name.replace(/[\\/:*?"<>|]+/g, '_')} - costing report.zip`);
    } finally {
      setZipping(null);
    }
  };

  const done = parts.filter(
    (p) => p.state === 'costed' || p.state === 'not_costed' || p.state === 'failed',
  ).length;
  const columns = PACK_COLUMNS.filter((c) => SHOWN.includes(c.key));
  const currency = parts.find((p) => p.row?.currency)?.row?.currency ?? '';
  const costedRows = parts.flatMap((p) => (p.row?.partCost != null ? [p.row] : []));
  const exWorks = costedRows.length > 0 && costedRows.every((r) => r.quote);
  const total = costedRows.reduce(
    (n, r) => n + ((exWorks ? r.quote?.total : r.partCost) ?? 0),
    0,
  );

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Cost a pack of sheet metal drawings</CardTitle>
          <CardDescription>
            Add PDF drawings or a zip of them. Each is read, gets its flat blank from the
            drawing, its process and material, is nested and costed. The results follow
            the should-cost report&apos;s columns, and the whole pack downloads as a zip.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
            <div className="space-y-1.5 lg:col-span-2">
              <Label htmlFor="pack-name">Project and BOM name</Label>
              <Input
                id="pack-name"
                value={settings.name}
                disabled={running}
                onChange={(e) => {
                  setSettings({ ...settings, name: e.target.value });
                }}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="pack-location">Factory</Label>
              <Select
                value={settings.location}
                disabled={running}
                onValueChange={(location) => {
                  setSettings({ ...settings, location });
                }}
              >
                <SelectTrigger id="pack-location">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(locations.length > 0 ? locations : [settings.location]).map((l) => (
                    <SelectItem key={l} value={l}>
                      {l}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="pack-batch">Batch size</Label>
              <Input
                id="pack-batch"
                type="number"
                min={1}
                value={settings.batchSize}
                disabled={running}
                onChange={(e) => {
                  setSettings({
                    ...settings,
                    batchSize: Math.max(1, Number(e.target.value) || 1),
                  });
                }}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="pack-volume">Annual volume</Label>
              <Input
                id="pack-volume"
                type="number"
                min={1}
                value={settings.annualVolume}
                disabled={running}
                onChange={(e) => {
                  setSettings({
                    ...settings,
                    annualVolume: Math.max(1, Number(e.target.value) || 1),
                  });
                }}
              />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <Button variant="outline" asChild disabled={running}>
              <label className="cursor-pointer">
                <Upload className="mr-2 h-4 w-4" aria-hidden />
                Choose PDFs or a zip
                <input
                  type="file"
                  accept=".pdf,.zip,application/pdf,application/zip"
                  multiple
                  className="sr-only"
                  disabled={running}
                  onChange={(e) => void choose(e.target.files)}
                />
              </label>
            </Button>
            <span className="text-sm text-muted-foreground" aria-live="polite">
              {drawings.length > 0
                ? `${drawings.length} drawing${drawings.length === 1 ? '' : 's'} ready`
                : 'No drawings chosen'}
            </span>
            <div className="flex items-center gap-2">
              <Switch
                id="pack-test"
                checked={settings.test}
                disabled={running}
                onCheckedChange={(test) => {
                  setSettings({ ...settings, test });
                }}
              />
              <Label htmlFor="pack-test">Test run (AI spend kept apart)</Label>
            </div>
            <div className="ml-auto flex gap-2">
              {running ? (
                <Button variant="outline" onClick={() => (stop.current = true)}>
                  Stop after the parts in hand
                </Button>
              ) : (
                <Button onClick={() => void start()} disabled={drawings.length === 0}>
                  {drawings.length === 0
                    ? 'Cost the drawings'
                    : `Cost ${drawings.length} drawing${drawings.length === 1 ? '' : 's'}`}
                </Button>
              )}
            </div>
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          {parts.length > 0 && (
            <div className="space-y-1">
              <Progress value={(done / parts.length) * 100} aria-label="Parts done" />
              <p className="text-xs text-muted-foreground">
                {done} of {parts.length} done
                {running ? ' — keep this page open while it runs' : ''}
              </p>
            </div>
          )}
        </CardContent>
      </Card>

      {parts.length > 0 && (
        <Card>
          <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
            <div>
              <CardTitle>Results</CardTitle>
              <CardDescription>
                {currency
                  ? `Total of the costed parts${exWorks ? ', ex-works' : ''}: ${currency} ${total.toFixed(2)}. `
                  : ''}
                Select a part for its operations, flat pattern, nest and DXF.
              </CardDescription>
            </div>
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={running}
                onClick={() => void refreshRows()}
              >
                Refresh
              </Button>
              <Button
                size="sm"
                disabled={running || zipping !== null || !parts.some((p) => p.row)}
                onClick={() => void download()}
              >
                {zipping ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />
                ) : (
                  <Download className="mr-2 h-4 w-4" aria-hidden />
                )}
                {zipping
                  ? `Building ${zipping.done}/${zipping.of}`
                  : 'Download report (.zip)'}
              </Button>
            </div>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="whitespace-nowrap">Drawing</TableHead>
                  <TableHead className="whitespace-nowrap">Status</TableHead>
                  {columns.map((c) => (
                    <TableHead
                      key={c.key}
                      className={
                        c.money ? 'whitespace-nowrap text-right' : 'whitespace-nowrap'
                      }
                    >
                      {c.header}
                      {c.money && currency ? ` (${currency})` : ''}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {parts.map((part) => (
                  <TableRow
                    key={part.key}
                    className={part.row ? 'cursor-pointer' : undefined}
                    onClick={() => {
                      if (part.row) show(part);
                    }}
                  >
                    <TableCell
                      className="max-w-[14rem] truncate font-medium"
                      title={part.file}
                    >
                      {part.row ? (
                        <button
                          type="button"
                          className="inline-flex min-h-6 items-center underline-offset-2 hover:underline"
                          onClick={(event) => {
                            event.stopPropagation();
                            show(part);
                          }}
                        >
                          {part.file}
                        </button>
                      ) : (
                        part.file
                      )}
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant={STATE_VARIANT[part.state]}
                        className={
                          part.state === 'failed' ? 'border-destructive' : undefined
                        }
                        title={part.detail}
                      >
                        {(part.state === 'reading' || part.state === 'costing') && (
                          <Loader2 className="mr-1 h-3 w-3 animate-spin" aria-hidden />
                        )}
                        {STATE_LABEL[part.state]}
                      </Badge>
                    </TableCell>
                    {columns.map((c) => {
                      const value = part.row ? c.value(part.row) : null;
                      return (
                        <TableCell
                          key={c.key}
                          className={
                            c.money
                              ? 'whitespace-nowrap text-right tabular-nums'
                              : 'whitespace-nowrap tabular-nums'
                          }
                        >
                          {value ?? '—'}
                        </TableCell>
                      );
                    })}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      {made && steps.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>AI spend</CardTitle>
            <CardDescription>
              {aiSpendTotals(steps)
                .map(
                  (t) =>
                    `${t.runKind === 'test' ? 'Test runs' : 'Production'}: ${t.calls} calls, ${t.tokens.toLocaleString('en-US')} tokens, ${usd(t.costUsd)}`,
                )
                .join(' · ')}
            </CardDescription>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Run</TableHead>
                  <TableHead>Step</TableHead>
                  <TableHead>Model</TableHead>
                  <TableHead className="text-right">Calls</TableHead>
                  <TableHead className="text-right">Tokens</TableHead>
                  <TableHead className="text-right">USD</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {steps.map((s) => (
                  <TableRow key={`${s.runKind}-${s.useCase}-${s.model}`}>
                    <TableCell>{s.runKind === 'test' ? 'Test' : 'Production'}</TableCell>
                    <TableCell>{stepName(s.useCase)}</TableCell>
                    <TableCell>{s.model}</TableCell>
                    <TableCell className="text-right tabular-nums">{s.calls}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {tokensOf(s).toLocaleString('en-US')}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {usd(s.costUsd)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      {open && (
        <PartDetail
          part={open}
          settings={settings}
          projectId={made?.projectId ?? null}
          onClose={() => {
            setOpen(null);
            window.setTimeout(() => opener.current?.focus(), 0);
          }}
        />
      )}
    </div>
  );
}
