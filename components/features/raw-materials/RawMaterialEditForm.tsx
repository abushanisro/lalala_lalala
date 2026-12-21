'use client';

import { useState } from 'react';
import { toast } from 'sonner';

import { StockPricesSection } from '@/components/features/raw-materials/RawMaterialPropertiesDialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  useRawMaterialEditor,
  useRawMaterialFilterOptions,
  useSaveRawMaterialEditor,
  type RawMaterialEditorData,
  type RawMaterialEditorSave,
} from '@/lib/api/hooks/useRawMaterials';
import {
  COST_REGION_LABELS,
  indiaPriceProvenance,
  regionCostOf,
  shownPrice,
  type CostRegion,
} from '@/lib/raw-materials/price-display';

function labelOf(key: string): string {
  const words = key.split('_').filter(Boolean);
  return words
    .map((w, i) => (i === 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w))
    .join(' ');
}

const NONE = '__none__';

type CoreDraft = {
  materialGroup: string;
  material: string;
  grade: string;
  materialType: string;
  materialDescription: string;
  costUsa: string;
};

const coreFrom = (m: RawMaterialEditorData['material']): CoreDraft => ({
  materialGroup: m.materialGroup ?? '',
  material: m.material ?? '',
  grade: m.description ?? '',
  materialType: m.materialType ?? '',
  materialDescription: m.materialDescription ?? '',
  costUsa: m.costUsa != null ? String(m.costUsa) : '',
});

const blankToNull = (v: string) => (v.trim() === '' ? null : v.trim());

export function RawMaterialEditForm({
  materialId,
  onClose,
  region = 'usa',
  inrPerUsd = null,
}: {
  materialId: string;
  onClose: () => void;
  region?: CostRegion;
  inrPerUsd?: number | null;
}) {
  const { data, isLoading, error } = useRawMaterialEditor(materialId);
  if (isLoading) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (error || !data)
    return <p className="text-sm text-red-500">Could not load this material.</p>;
  return (
    <EditBody
      key={materialId}
      editor={data}
      onClose={onClose}
      region={region}
      inrPerUsd={inrPerUsd}
    />
  );
}

function EditBody({
  editor,
  onClose,
  region,
  inrPerUsd,
}: {
  editor: RawMaterialEditorData;
  onClose: () => void;
  region: CostRegion;
  inrPerUsd: number | null;
}) {
  const materialId = editor.material.id;
  const save = useSaveRawMaterialEditor(materialId);
  const { data: options } = useRawMaterialFilterOptions();
  const readOnly = !editor.editable;

  const initialCore = coreFrom(editor.material);
  const [core, setCore] = useState<CoreDraft>(initialCore);
  const [propDrafts, setPropDrafts] = useState<Record<string, string>>({});

  const regionLabel = COST_REGION_LABELS[region];
  const regionPrice = shownPrice(
    regionCostOf(editor.material, region),
    region,
    inrPerUsd,
  );
  const provenance = region === 'india' ? indiaPriceProvenance(editor.material) : null;
  const currentText = (p: RawMaterialEditorData['properties'][number]) =>
    (p.valueNum ?? p.valueText ?? '').toString();

  const coreChanged = (Object.keys(core) as Array<keyof CoreDraft>).some(
    (k) => core[k] !== initialCore[k],
  );
  const propChanges = editor.properties.flatMap((p) => {
    const raw = propDrafts[p.propertyKey];
    return raw === undefined || raw.trim() === currentText(p)
      ? []
      : [{ p, raw: raw.trim() }];
  });
  const changeCount = (coreChanged ? 1 : 0) + propChanges.length;

  const withCurrent = (list: string[] | undefined, current: string) =>
    Array.from(new Set([...(list ?? []), ...(current ? [current] : [])])).sort();

  const onSave = () => {
    if (readOnly) return;
    if (!core.materialGroup.trim() || !core.material.trim()) {
      toast.error('Process group and source name are required');
      return;
    }
    const costRaw = core.costUsa.trim();
    const cost = costRaw === '' ? null : Number(costRaw);
    if (cost !== null && (!Number.isFinite(cost) || cost < 0)) {
      toast.error('Cost must be a non-negative number');
      return;
    }

    const properties: RawMaterialEditorSave['properties'] = [];
    for (const { p, raw } of propChanges) {
      if (p.valueNum !== null) {
        const num = Number(raw);
        if (raw === '' || !Number.isFinite(num)) {
          toast.error(`${labelOf(p.propertyKey)} must be a number`);
          return;
        }
        properties.push({ propertyKey: p.propertyKey, valueNum: num });
      } else {
        properties.push({ propertyKey: p.propertyKey, valueText: raw || null });
      }
    }

    save.mutate(
      {
        core: {
          materialGroup: core.materialGroup.trim(),
          material: core.material.trim(),
          grade: blankToNull(core.grade),
          materialType: blankToNull(core.materialType),
          materialDescription: blankToNull(core.materialDescription),
          costUsa: cost,
        },
        properties,
        stockPrices: [],
      },
      {
        onSuccess: () => {
          toast.success('Material saved');
          onClose();
        },
        onError: (e: Error) => toast.error(e.message || 'Could not save material'),
      },
    );
  };

  const setCoreField = (k: keyof CoreDraft) => (v: string) =>
    setCore((c) => ({ ...c, [k]: v }));

  const dropdown = (
    label: string,
    k: 'materialGroup' | 'materialType',
    list: string[] | undefined,
    optional: boolean,
  ) => {
    const choices = withCurrent(list, core[k]);
    return (
      <div className="space-y-2">
        <label className="text-sm font-medium">{label}</label>
        <Select
          value={core[k] || (optional ? NONE : '')}
          onValueChange={(v) => setCoreField(k)(v === NONE ? '' : v)}
          disabled={readOnly}
        >
          <SelectTrigger>
            <SelectValue placeholder={`Select ${label.toLowerCase()}`} />
          </SelectTrigger>
          <SelectContent>
            {optional && <SelectItem value={NONE}>None</SelectItem>}
            {choices.map((c) => (
              <SelectItem key={c} value={c}>
                {c}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    );
  };

  return (
    <div className="space-y-6">
      {readOnly && editor.readOnlyReason && (
        <p
          role="note"
          className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200"
        >
          {editor.readOnlyReason}
        </p>
      )}
      <section className="space-y-4 p-4 bg-secondary/30 rounded-lg">
        <h3 className="text-sm font-semibold text-foreground">Material</h3>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {dropdown('Process group', 'materialGroup', options?.materialGroups, false)}
          <div className="space-y-2">
            <label className="text-sm font-medium">Name (reference key)</label>
            <Input value={editor.material.materialGrade ?? ''} disabled />
          </div>
          <div className="space-y-2">
            <label className="text-sm font-medium">Source name *</label>
            <Input
              value={core.material}
              onChange={(e) => setCoreField('material')(e.target.value)}
              disabled={readOnly}
            />
          </div>
          <div className="space-y-2">
            <label className="text-sm font-medium">Grade</label>
            <Input
              value={core.grade}
              onChange={(e) => setCoreField('grade')(e.target.value)}
              disabled={readOnly}
            />
          </div>
          {dropdown('Material type', 'materialType', options?.materialTypes, true)}
          <div className="space-y-2 md:col-span-2">
            <label className="text-sm font-medium">Description</label>
            <Input
              value={core.materialDescription}
              onChange={(e) => setCoreField('materialDescription')(e.target.value)}
              disabled={readOnly}
            />
          </div>
          {(readOnly || region !== 'usa') && (
            <div className="space-y-2">
              <label className="text-sm font-medium">Cost per kg ({regionLabel})</label>
              <div
                className="flex h-10 items-baseline gap-2 rounded-md border border-input bg-muted/40 px-3 py-2 font-mono text-sm"
                title={provenance?.detail}
              >
                {regionPrice ? (
                  <>
                    <span className="font-semibold">{regionPrice.primary}</span>
                    {regionPrice.secondary && (
                      <span className="text-muted-foreground">
                        {regionPrice.secondary}
                      </span>
                    )}
                  </>
                ) : (
                  <span className="text-muted-foreground">Not set</span>
                )}
              </div>
              {provenance && (
                <p className="text-[11px] text-muted-foreground">
                  {provenance.line}
                  {provenance.stale && (
                    <span className="ml-1.5 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-900">
                      {provenance.stale}
                    </span>
                  )}
                </p>
              )}
            </div>
          )}
          {!readOnly && (
            <div className="space-y-2">
              <label className="text-sm font-medium">USA cost (USD/kg)</label>
              <Input
                type="number"
                step="0.001"
                placeholder="e.g., 5.981"
                value={core.costUsa}
                onChange={(e) => setCoreField('costUsa')(e.target.value)}
              />
            </div>
          )}
        </div>
      </section>

      <section className="space-y-3 p-4 bg-secondary/30 rounded-lg">
        <h3 className="text-sm font-semibold text-foreground">Properties</h3>
        {editor.properties.length === 0 && (
          <p className="text-xs text-muted-foreground">No properties on file.</p>
        )}
        {editor.properties.length > 0 && (
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b text-left text-muted-foreground">
                <th className="py-1 pr-2 font-medium">Property</th>
                <th className="py-1 pr-2 font-medium">Value</th>
                <th className="py-1 pr-2 font-medium">Unit</th>
                <th className="py-1 font-medium">Source</th>
              </tr>
            </thead>
            <tbody>
              {editor.properties.map((p) => (
                <tr key={p.propertyKey} className="border-b border-border/40">
                  <td className="py-1 pr-2">{labelOf(p.propertyKey)}</td>
                  <td className="py-1 pr-2">
                    <Input
                      className="h-7 font-mono text-xs"
                      type={p.valueNum !== null ? 'number' : 'text'}
                      step="any"
                      value={propDrafts[p.propertyKey] ?? currentText(p)}
                      onChange={(e) =>
                        setPropDrafts((d) => ({ ...d, [p.propertyKey]: e.target.value }))
                      }
                      disabled={readOnly}
                    />
                  </td>
                  <td className="py-1 pr-2">{p.unit ?? 'Not set'}</td>
                  <td className="py-1 text-muted-foreground">{p.sourceVersion}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="space-y-2 p-4 bg-secondary/30 rounded-lg">
        <StockPricesSection
          materialId={materialId}
          region={region}
          inrPerUsd={inrPerUsd}
          ownPrice={regionPrice}
          className=""
        />
        <p className="text-xs text-muted-foreground">
          Stock prices are shared by every row of this alloy, so they are not changed
          here.
        </p>
      </section>

      <div className="flex gap-3">
        <Button variant="outline" onClick={onClose} className="flex-1">
          {readOnly ? 'Close' : 'Cancel'}
        </Button>
        <Button
          onClick={onSave}
          disabled={readOnly || changeCount === 0 || save.isPending}
          className="flex-1"
        >
          {save.isPending
            ? 'Saving…'
            : `Save changes${changeCount ? ` (${changeCount})` : ''}`}
        </Button>
      </div>
    </div>
  );
}
