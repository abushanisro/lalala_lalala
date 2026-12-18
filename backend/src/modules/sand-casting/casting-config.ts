import { type CastingAnalysisConfig } from './casting-analysis.types';

export const DRAW_AXIS_INPUT = 'draw-axis';
export const PART_INPUT = 'part.step';

export interface WorkerInput {
  name: string;
  bytes: Buffer;
}

export function workerInputs(step: Buffer, config: CastingAnalysisConfig): WorkerInput[] {
  const inputs: WorkerInput[] = [{ name: PART_INPUT, bytes: step }];
  if (config.drawDirection !== 'auto') {
    inputs.push({
      name: DRAW_AXIS_INPUT,
      bytes: Buffer.from(config.drawDirection, 'utf8'),
    });
  }
  return inputs;
}

export function drawDirectionMismatch(
  result: unknown,
  config: CastingAnalysisConfig,
): string | null {
  const parts =
    (
      result as {
        parts?: Array<{
          casting?: { draw_axis?: unknown; draw_axis_source?: unknown } | null;
        }>;
      } | null
    )?.parts ?? [];
  for (const part of parts) {
    const c = part.casting;
    if (!c) continue;
    if (config.drawDirection === 'auto') {
      if (c.draw_axis_source !== 'auto')
        return `asked for the automatic draw axis, the worker reports "${String(c.draw_axis_source)}"`;
    } else if (
      c.draw_axis_source !== 'requested' ||
      c.draw_axis !== config.drawDirection
    ) {
      return `asked for draw axis ${config.drawDirection}, the worker reports ${String(c.draw_axis)} (${String(c.draw_axis_source)})`;
    }
  }
  return null;
}

export function castingWorkerAvailable(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return !!env.CASTING_WORKER_SOCKET && env.CASTING_ANALYSIS_RUNNER !== 'off';
}
