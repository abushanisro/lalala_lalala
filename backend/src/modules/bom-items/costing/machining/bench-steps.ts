import { detectMaterialClass } from './process/cost-machining-engine';

export interface BenchStep {
  operation: string;
  sec: number | null;
  source: string;
}

export function isFerrousMaterial(
  materialType: string | null | undefined,
  grade: string | null | undefined,
): boolean {
  const type = (materialType ?? '').trim();
  if (type && !/^(default|generic)$/i.test(type)) return /steel|iron/i.test(type);
  if (!grade?.trim()) return false;
  return ['mild_steel', 'stainless', 'tool_steel'].includes(detectMaterialClass(grade));
}

export function benchStepsFor(
  steps: readonly BenchStep[],
  materialType: string | null | undefined,
  grade: string | null | undefined,
): { steps: BenchStep[]; notes: string[] } {
  if (isFerrousMaterial(materialType, grade)) return { steps: [...steps], notes: [] };
  const spark = steps.filter((s) => s.operation === 'Spark Testing');
  if (!spark.length) return { steps: [...steps], notes: [] };
  const what = grade?.trim() || materialType?.trim() || 'the material';
  return {
    steps: steps.filter((s) => s.operation !== 'Spark Testing'),
    notes: [
      `Spark Testing not charged: ${what} is not a steel or an iron, and a spark test identifies only those (by the sparks they throw on a grinding wheel).`,
    ],
  };
}
