'use client';

import { useState } from 'react';

import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Loader2,
  Pencil,
} from '@/components/ui/icons';
import {
  columnGroups,
  columnsFor,
  formatCell,
  readCellInput,
  visibleRows,
  type CellEdit,
  type ColumnSet,
  type CostColumn,
  type CostRow,
  type CostTable as CostTableData,
  type Display,
} from '@/lib/costing/cost-table';
import { cn } from '@/lib/utils';

export type EditCell = (
  row: CostRow,
  column: CostColumn,
  edit: CellEdit,
  value: number,
  text: string,
) => Promise<string | null>;

export function CostTable({
  table,
  columns,
  display,
  onEditCell,
}: {
  table: CostTableData;
  columns: ColumnSet;
  display: Display;
  onEditCell?: EditCell;
}) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const cols = columnsFor(table, columns);
  const rows = visibleRows(table.rows, collapsed);
  const full = columns === 'all';
  const toggle = (id: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  };

  return (
    <table className="w-full border-separate border-spacing-0 text-xs">
      <thead className="sticky top-0 z-20 bg-muted text-muted-foreground">
        {full && (
          <tr>
            <th className="sticky left-0 z-30 bg-muted" />
            {columnGroups(cols).map((g, i) => (
              <th
                key={`${g.group}-${i}`}
                colSpan={g.span}
                className="border-b border-l border-border/60 px-2 py-1 text-center text-[10px] font-semibold uppercase tracking-wide"
              >
                {g.group}
              </th>
            ))}
          </tr>
        )}
        <tr>
          <th
            className={cn(
              'sticky left-0 z-30 border-b border-border bg-muted px-2 py-1.5 text-left text-[10px] font-semibold uppercase tracking-wide',
              full ? 'min-w-[220px]' : 'min-w-[130px]',
            )}
          >
            Cost object
          </th>
          {cols.map((c) => (
            <th
              key={c.key}
              title={c.note}
              className={cn(
                'border-b border-l border-border/60 px-2 py-1.5 text-[10px] font-semibold',
                full ? 'whitespace-nowrap' : 'min-w-[60px] leading-tight',
                c.unit === 'text' ? 'text-left' : 'text-right',
                !c.modelled && 'text-muted-foreground/60',
              )}
            >
              {c.label}
              {c.note && <span className="ml-0.5 align-super text-[8px]">ⓘ</span>}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr
            key={r.id}
            className={cn(
              'group hover:bg-muted/40',
              r.kind === 'part' && 'bg-muted/30 font-semibold',
              r.kind === 'group' && 'font-medium',
              r.kind === 'phase' && 'text-muted-foreground',
            )}
          >
            <td className="sticky left-0 z-10 border-b border-border/40 bg-background group-hover:bg-muted/40 px-2 py-1">
              <div
                className="flex items-center gap-1"
                style={{ paddingLeft: r.depth * 14 }}
              >
                {r.hasChildren ? (
                  <button
                    type="button"
                    onClick={() => {
                      toggle(r.id);
                    }}
                    aria-label={
                      collapsed.has(r.id) ? `Expand ${r.name}` : `Collapse ${r.name}`
                    }
                    className="rounded p-0.5 hover:bg-muted"
                  >
                    {collapsed.has(r.id) ? (
                      <ChevronRight className="h-3 w-3" />
                    ) : (
                      <ChevronDown className="h-3 w-3" />
                    )}
                  </button>
                ) : (
                  <span className="w-4" />
                )}
                {r.status === 'ok' ? (
                  <CheckCircle2
                    className="h-3 w-3 shrink-0 text-emerald-500"
                    aria-label="Costed"
                  />
                ) : (
                  <AlertTriangle
                    className="h-3 w-3 shrink-0 text-amber-500"
                    aria-label={r.statusNote ?? 'Needs attention'}
                  />
                )}
                <span className="truncate" title={r.statusNote ?? r.note ?? r.name}>
                  {r.name}
                </span>
                {r.note && (
                  <span className="truncate text-[10px] font-normal text-muted-foreground">
                    {r.note}
                  </span>
                )}
              </div>
            </td>
            {cols.map((c) => {
              const edit = onEditCell ? r.edits?.[c.key] : undefined;
              return (
                <td
                  key={c.key}
                  className={cn(
                    'whitespace-nowrap border-b border-l border-border/40 px-2 py-1 tabular-nums',
                    c.unit === 'text' ? 'text-left' : 'text-right',
                    !c.modelled && 'text-muted-foreground/40',
                  )}
                >
                  {edit && onEditCell ? (
                    <EditableCell
                      row={r}
                      column={c}
                      edit={edit}
                      display={display}
                      onEdit={onEditCell}
                    />
                  ) : (
                    formatCell(r.values[c.key], c, display)
                  )}
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function EditableCell({
  row,
  column,
  edit,
  display,
  onEdit,
}: {
  row: CostRow;
  column: CostColumn;
  edit: CellEdit;
  display: Display;
  onEdit: EditCell;
}) {
  const current = row.values[column.key];
  const [text, setText] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = () => {
    if (!saving) {
      setText(current == null || current === '' ? '' : String(current));
      setError(null);
    }
  };
  const close = () => {
    setText(null);
    setError(null);
  };
  const save = async () => {
    if (text === null) return;
    const read = readCellInput(text, edit);
    if (!read.ok) {
      setError(read.error);
      return;
    }
    if (Number(current) === read.value) {
      close();
      return;
    }
    setSaving(true);
    const failed = await onEdit(row, column, edit, read.value, text);
    setSaving(false);
    if (failed) setError(failed);
    else close();
  };
  const label = `${column.label} of ${row.name}`;

  if (text === null) {
    return (
      <span
        className="group/cell inline-flex w-full items-center justify-end gap-1.5"
        onDoubleClick={open}
      >
        <button
          type="button"
          onClick={open}
          aria-label={`Edit ${label}`}
          title={`Edit ${label}`}
          className="rounded p-0.5 text-muted-foreground/60 hover:bg-primary/10 hover:text-primary focus-visible:text-primary"
        >
          <Pencil className="h-3 w-3" />
        </button>
        {formatCell(current, column, display)}
      </span>
    );
  }
  return (
    <span className="inline-flex flex-col items-end gap-0.5">
      <span className="inline-flex items-center gap-1">
        {saving && (
          <Loader2
            className="h-3 w-3 animate-spin text-primary"
            aria-label="Recalculating the cost"
          />
        )}
        <input
          autoFocus
          aria-label={label}
          inputMode="decimal"
          value={text}
          disabled={saving}
          onChange={(e) => {
            setText(e.target.value);
            setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void save();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              close();
            }
          }}
          className={cn(
            'w-24 rounded border bg-background px-1.5 py-0.5 text-right text-xs tabular-nums outline-none focus:ring-1 focus:ring-primary',
            error ? 'border-destructive' : 'border-primary/60',
          )}
        />
      </span>
      {error ? (
        <span
          role="alert"
          className="max-w-[16rem] whitespace-normal text-left text-[10px] text-destructive"
        >
          {error}
        </span>
      ) : (
        <span className="text-[10px] text-muted-foreground">
          {saving ? 'Recalculating…' : 'Enter to set · Esc to cancel'}
        </span>
      )}
    </span>
  );
}
