import type {
  AssemblyNode,
  AssemblyReport,
  CadUploadDrawing,
} from '@/lib/api/cad-uploads';
import type {
  AssemblyContext,
  AssemblyPartContext,
  PartDrawing,
  WrittenAssemblyPlan,
} from '@/lib/api/intake-plans';

export const MOST_PLANNED_PARTS = 60;

function parentsOf(
  nodes: readonly AssemblyNode[],
  parent = '',
  out = new Map<string, string>(),
): Map<string, string> {
  for (const node of nodes) {
    if (node.kind === 'part' && parent && !out.has(node.definition))
      out.set(node.definition, parent);
    parentsOf(node.children, node.kind === 'part' ? parent : node.name, out);
  }
  return out;
}

const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

export function drawingsByPart(
  drawings: readonly CadUploadDrawing[],
): Map<string, PartDrawing> {
  const stated = new Map<string, PartDrawing>();
  for (const drawing of drawings) {
    const states = drawing.states;
    if (!drawing.partKey || !states || stated.has(drawing.partKey)) continue;
    stated.set(drawing.partKey, {
      file: baseName(drawing.path),
      material: states.material ?? '',
      finish: states.finish ?? '',
      weightG: states.weightG,
      process: states.process ?? '',
      notes: states.notes.slice(0, 6),
    });
  }
  return stated;
}

export function drawingWords(
  part: Pick<AssemblyPartContext, 'name' | 'drawing'>,
): string {
  const drawing = part.drawing;
  if (!drawing) return '';
  const stated = [
    ...(drawing.material ? [`material ${drawing.material}`] : []),
    ...(drawing.finish ? [`finish ${drawing.finish}`] : []),
    ...(drawing.weightG !== null
      ? [`${Number(drawing.weightG.toFixed(drawing.weightG < 10 ? 1 : 0))} g`]
      : []),
  ];
  const more =
    drawing.notes.length > 0
      ? `${stated.length > 0 ? ', and ' : ''}${drawing.notes.length} ${drawing.notes.length === 1 ? 'note' : 'notes'} that bear on its cost`
      : '';
  return stated.length === 0 && more === ''
    ? ''
    : `${drawing.file} states of ${part.name}: ${stated.join(', ')}${more}.`;
}

export function assemblyContext(
  file: string,
  report: AssemblyReport,
  drawings: readonly CadUploadDrawing[] = [],
): AssemblyContext {
  const parents = parentsOf(report.assembly);
  const stated = drawingsByPart(drawings);
  const parts: AssemblyPartContext[] = [...report.parts]
    .sort((a, b) => b.quantityTotal - a.quantityTotal)
    .slice(0, MOST_PLANNED_PARTS)
    .map((part) => {
      const box = part.boundingBox,
        drawing = stated.get(part.id);
      const sides = box
        ? [box.length, box.width, box.height].sort((x, y) => y - x)
        : null;
      return {
        key: part.id,
        name: part.name || part.id,
        quantity: Math.max(1, Math.round(part.quantityTotal)),
        sizeMm: sides?.every((side) => Number.isFinite(side) && side > 0)
          ? [sides[0] ?? 0, sides[1] ?? 0, sides[2] ?? 0]
          : null,
        volumeMm3:
          typeof part.volumeMm3 === 'number' && Number.isFinite(part.volumeMm3)
            ? part.volumeMm3
            : null,
        within: parents.get(part.id) ?? '',
        ...(drawing ? { drawing } : {}),
      };
    });
  return { file, parts, partsTotal: report.parts.length };
}

export function assemblyWords(context: AssemblyContext): string {
  const count = context.partsTotal;
  const sized = context.parts
    .filter((part) => part.sizeMm)
    .sort((a, b) => (b.sizeMm?.[0] ?? 0) - (a.sizeMm?.[0] ?? 0));
  const largest = sized[0];
  const most = [...context.parts].sort((a, b) => b.quantity - a.quantity)[0];
  const size = (part: AssemblyPartContext) =>
    part.sizeMm ? `${part.sizeMm.map((side) => Math.round(side)).join(' × ')} mm` : '';
  return [
    `Read ${context.file}: ${count} distinct ${count === 1 ? 'part' : 'parts'}, with their true sizes from the CAD.`,
    ...(largest ? [`The largest is ${largest.name} (${size(largest)}).`] : []),
    ...(most && most.quantity > 1
      ? [`The most used is ${most.name}, ${most.quantity} per product.`]
      : []),
  ].join(' ');
}

export function planForPart(
  plan: WrittenAssemblyPlan,
  definition: string,
): { processGroup: string; process?: string; materialGrade: string; why: string } {
  const own = plan.parts.find((part) => part.key === definition);
  return own
    ? {
        processGroup: own.processGroup,
        ...(own.process ? { process: own.process } : {}),
        materialGrade: own.materialGrade,
        why: own.why,
      }
    : { ...plan.fallback, why: "As the plan's other parts." };
}
