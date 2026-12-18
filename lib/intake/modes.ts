export const INTAKE_MODES = [
  { key: 'build', label: 'Build', hint: 'Create the project and cost the parts at once' },
  {
    key: 'plan',
    label: 'Plan',
    hint: 'Show the plan first, researched on the web; nothing is created until you say so',
  },
  {
    key: 'ask',
    label: 'Ask',
    hint: 'Ask about drawings, STEP or Parasolid files or a zip, or about making a part; nothing is created',
  },
] as const;

export type IntakeMode = (typeof INTAKE_MODES)[number]['key'];

export const DEFAULT_INTAKE_MODE: IntakeMode = 'plan';

export function intakeModeFrom(saved: string | null | undefined): IntakeMode {
  return INTAKE_MODES.find((m) => m.key === saved)?.key ?? DEFAULT_INTAKE_MODE;
}

export function intakeModeOf(mode: IntakeMode): (typeof INTAKE_MODES)[number] {
  return INTAKE_MODES.find((m) => m.key === mode) ?? INTAKE_MODES[1];
}

export const INTAKE_SEND: Record<IntakeMode, string> = {
  build: 'Read the files and create',
  plan: 'Read the files',
  ask: 'Ask',
};
export const INTAKE_BOX: Record<IntakeMode, string> = {
  build: 'What the job is',
  plan: 'What the job is',
  ask: 'Your question',
};
export const ASK_PLACEHOLDER = 'Ask about the drawing, or about making a part';
